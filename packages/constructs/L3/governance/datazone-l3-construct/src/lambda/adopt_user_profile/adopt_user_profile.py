# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

import json
import time
import boto3
import os
import logging
from botocore import config

solution_identifier = os.getenv("USER_AGENT_STRING")
user_agent_extra_param = {"user_agent_extra": solution_identifier}
config = config.Config(**user_agent_extra_param)

datazone_client = boto3.client('datazone', config=config)
cfn_client = boto3.client('cloudformation', config=config)

logging.basicConfig(
    format="%(name)s: %(asctime)s | %(levelname)s | %(filename)s:%(lineno)s | %(process)d >>> %(message)s | Function: %(funcName)s | %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
    level=os.environ.get('LOG_LEVEL', 'INFO').upper()
)
logger = logging.getLogger("Adopt user profile")

# Runs before a native AWS::DataZone::UserProfile (IAM role) is created, so that the native
# resource can adopt a profile that already exists for the same (domain, role ARN).
#
# DataZone has no DeleteUserProfile API, so profiles outlive the stacks that created them.
# The native resource handler adopts an existing DEACTIVATED profile, but fails with
# AlreadyExists when the existing profile is ACTIVATED and not owned by the stack. For IAM
# roles the only valid status transition is ACTIVATED <-> DEACTIVATED, so an ACTIVATED
# orphan is deactivated here and the native resource then re-activates (adopts) it.
#
# A profile that was never activated (e.g. the custom-resource role's profile) instead moves
# through ASSIGNED <-> NOT_ASSIGNED, and the only valid transition there is
# NOT_ASSIGNED -> ASSIGNED. This function returns the status the native CfnUserProfile should
# request (via a property override) so it targets whichever status family the existing
# profile is actually in. For NOT_ASSIGNED/ASSIGNED, no pre-emptive update is made: calling
# create-user-profile against an ASSIGNED profile with a mismatched status creates a duplicate
# rather than adopting it, so the override must already match on the native resource's call.
#
# When the stack already owns the native profile, the returned status is never re-derived from
# live state: every release before this one hardcoded ACTIVATED, and a stack created on one of
# those releases can have a profile that settled at ASSIGNED anyway (DataZone ignores the
# requested status on create for a profile that's never truly activated, e.g. a custom-resource
# role). Upgrading such a stack would otherwise change the override's resolved value from
# ACTIVATED to ASSIGNED on that first deploy -- a genuine property change CloudFormation applies
# via Update -- and if any other resource in that same deploy failed, CloudFormation would roll
# the profile back to ACTIVATED, which DataZone rejects (ASSIGNED has no valid transition back
# to the ACTIVATED family), landing the stack in UPDATE_ROLLBACK_FAILED. Returning the same
# value every time for an already-owned profile means CloudFormation never sees a change and
# never calls Update on it at all, so that failure mode can't occur. The value is recovered from
# this resource's own PhysicalResourceId rather than re-read from live state, so it stays fixed
# even if some later change makes this resource run again against an already-adopted profile.
#
# A profile adopted by an earlier release of this fix -- before this PhysicalResourceId scheme
# existed -- has no recoverable status either, but ACTIVATED is the wrong default for it: that
# release already corrected such a profile to live-matching state (e.g. ASSIGNED), and the
# current template already reflects that, so defaulting to ACTIVATED would be the same kind of
# unintended property change this whole mechanism exists to avoid. The two cases are
# distinguished by RequestType: a profile old enough to predate every version of this fix has
# never had this resource at all, so this resource's own first invocation for it is a Create.
# One that was already adopted under an earlier version of this fix already has this resource,
# so a further invocation is an Update. Only in that case is live state read once as a safe,
# one-time fallback -- safe because the template already matches live state there, so the read
# produces no change -- and from then on the result is recoverable without reading it again.

# Stack resource statuses in which the native profile is not (yet) owned by the stack.
NOT_OWNED_RESOURCE_STATUSES = ('CREATE_IN_PROGRESS', 'CREATE_FAILED', 'DELETE_COMPLETE')

# Statuses this function ever returns; used to validate a recovered PhysicalResourceId so a
# physical id from before this scheme existed (no embedded status) can't be echoed back as-is.
VALID_STATUSES = ('ACTIVATED', 'ASSIGNED')


def lambda_handler(event, context):
    logger.info("Starting the function")
    logger.debug(json.dumps(event, indent=2))
    logger.info("Sleeping 30 seconds to allow for IAM permission propagation")
    # nosemgrep
    time.sleep(30)
    if event['RequestType'] == 'Create' or event['RequestType'] == 'Update':
        return handle_create_update(event, context)
    # Delete is a no-op: the native profile resource handles its own deletion.
    return {"Status": "200"}


def handle_create_update(event, context):
    resource_config = event['ResourceProperties']

    domain_identifier = resource_config.get('domainIdentifier', None)
    if domain_identifier is None:
        raise Exception("Unable to parse domainIdentifier from event.")
    user_identifier = resource_config.get('userIdentifier', None)
    if user_identifier is None:
        raise Exception("Unable to parse userIdentifier from event.")
    profile_logical_id = resource_config.get('profileLogicalId', None)
    if profile_logical_id is None:
        raise Exception("Unable to parse profileLogicalId from event.")

    # Nothing to adopt: the stack already owns the native profile, so keep returning whatever
    # was last returned rather than re-deriving a status from live state (see module docstring).
    if is_profile_owned_by_stack(event['StackId'], profile_logical_id):
        status = previous_status(event)
        if status is None:
            if event['RequestType'] == 'Create':
                # This resource has never run before for this profile, and the native resource
                # already existing means it predates every version of this fix (see module
                # docstring) -- ACTIVATED is what all of them hardcoded, matching the template.
                status = 'ACTIVATED'
            else:
                # This resource HAS run before (RequestType == 'Update'), under code that
                # predated this PhysicalResourceId scheme. Read live state once as that code
                # did, rather than assuming ACTIVATED (see module docstring).
                status = read_live_status(domain_identifier, user_identifier) or 'ACTIVATED'
            logger.info(
                f"User profile {profile_logical_id} is owned by the stack with no recoverable "
                f"prior status ({event['RequestType']}); resolved to {status}"
            )
        else:
            logger.info(f"User profile {profile_logical_id} is already owned by the stack; keeping status {status}")
        return build_response(domain_identifier, user_identifier, status)

    try:
        response = datazone_client.get_user_profile(
            domainIdentifier=domain_identifier,
            userIdentifier=user_identifier,
            type='IAM',
        )
    except datazone_client.exceptions.ResourceNotFoundException:
        logger.info(f"No existing user profile for {user_identifier}; it will be created")
        return build_response(domain_identifier, user_identifier, 'ACTIVATED')

    profile_id = response['id']
    status = response.get('status')
    # NOT_ASSIGNED/ASSIGNED profiles stay in that status family; everything else (including an
    # unseen/legacy status) targets ACTIVATED, matching today's behavior for existing stacks.
    target_status = 'ASSIGNED' if status in ('NOT_ASSIGNED', 'ASSIGNED') else 'ACTIVATED'

    if status == 'ACTIVATED':
        logger.info(f"Deactivating orphaned user profile {profile_id} so it can be adopted")
        datazone_client.update_user_profile(
            domainIdentifier=domain_identifier,
            userIdentifier=user_identifier,
            type='IAM',
            status='DEACTIVATED',
        )
    else:
        logger.info(f"Existing user profile {profile_id} has status {status}; leaving as-is for adoption")
    return build_response(domain_identifier, user_identifier, target_status)


def build_response(domain_identifier, user_identifier, status):
    return {
        "Status": "200",
        # Embeds the resolved status so a later invocation (previous_status) can recover it
        # without re-reading live state. Changing this value is treated by CloudFormation as a
        # replacement of this custom resource -- it issues a (no-op, see lambda_handler) Delete
        # against the prior physical id -- which only happens when the status genuinely changes.
        "PhysicalResourceId": f"{domain_identifier}#{user_identifier}#{status}",
        "Data": {"status": status},
    }


def read_live_status(domain_identifier, user_identifier):
    """The status family (ACTIVATED or ASSIGNED) the existing profile is currently in, or None
    if no profile exists. Used only as a one-time fallback -- see handle_create_update."""
    try:
        response = datazone_client.get_user_profile(
            domainIdentifier=domain_identifier,
            userIdentifier=user_identifier,
            type='IAM',
        )
    except datazone_client.exceptions.ResourceNotFoundException:
        return None
    status = response.get('status')
    return 'ASSIGNED' if status in ('NOT_ASSIGNED', 'ASSIGNED') else 'ACTIVATED'


def previous_status(event):
    physical_id = event.get('PhysicalResourceId')
    if not physical_id:
        return None
    _, _, status = physical_id.rpartition('#')
    # A physical id from before this scheme existed (no embedded status, e.g. the framework's
    # own default of the original request id) must not be echoed back as a status value.
    return status if status in VALID_STATUSES else None


def is_profile_owned_by_stack(stack_id, logical_id):
    try:
        response = cfn_client.describe_stack_resource(StackName=stack_id, LogicalResourceId=logical_id)
    except cfn_client.exceptions.ClientError as e:
        if e.response['Error']['Code'] == 'ValidationError' and 'does not exist' in e.response['Error']['Message']:
            return False
        raise
    detail = response['StackResourceDetail']
    return bool(detail.get('PhysicalResourceId')) and detail['ResourceStatus'] not in NOT_OWNED_RESOURCE_STATUSES
