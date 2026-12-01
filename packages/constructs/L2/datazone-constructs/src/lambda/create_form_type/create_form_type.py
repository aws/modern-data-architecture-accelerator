# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""
Custom Resource to create a DataZone (SMUS) metadata form type.

CreateFormType requires the caller to be an owner/member of the owning project.
The CloudFormation execution role is only granted project-creation authorization
on the domain, so it cannot create form types directly (403). This handler runs
under the domain custom-resource role, which is made a PROJECT_OWNER of the
project, and creates the form type via the DataZone API on its behalf.

When the project's domain lives in a different account (assumeRoleArn set),
get_datazone_client assumes into a narrowly-scoped role in that account instead --
see MdaaDatazoneFormTypeProps.assumeRoleArn (lib/form-type.ts) for why this
cross-account hop exists, and CommonDomainHelper.createFormTypeBridgeRoles
(datazone-l3-construct) for how that role is created and trusted.
"""

import os
import re
import time
import logging
from typing import Any, Callable

import boto3
from botocore import config
from botocore.exceptions import ClientError

solution_identifier = os.getenv("USER_AGENT_STRING")
user_agent_extra_param = {"user_agent_extra": solution_identifier}
boto_config = config.Config(**user_agent_extra_param)

logging.basicConfig(
    format="%(name)s: %(asctime)s | %(levelname)s | %(filename)s:%(lineno)s | %(process)d >>> %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
    level=os.environ.get("LOG_LEVEL", "INFO").upper(),
)
logger = logging.getLogger(__name__)

# handlerRole is granted CreateFormType via the CREATE_FORM_TYPE project grant that comes with
# the CfnProjectMembership making it a project owner (see project.ts). That membership reporting
# CREATE_COMPLETE only means DataZone accepted the write; the grant can take a few seconds longer
# to become authoritative, so a Create arriving right after can still be denied. Retried here
# because botocore's standard mode does not retry AccessDeniedException.
TRANSIENT_ERROR_CODES = ("AccessDeniedException",)
TRANSIENT_RETRY_DELAYS = (1, 2, 4, 8, 16)


def call_datazone(operation: Callable[..., dict], **kwargs: Any) -> dict:
    """Call a DataZone operation, retrying the transient errors botocore does not retry."""
    for delay in TRANSIENT_RETRY_DELAYS:
        try:
            return operation(**kwargs)
        except ClientError as error:
            code = error.response.get("Error", {}).get("Code")
            if code not in TRANSIENT_ERROR_CODES:
                raise
            logger.warning("%s failed with %s; retrying in %ss", operation.__name__, code, delay)
            time.sleep(delay)
    return operation(**kwargs)


def get_datazone_client(resource_config: dict) -> Any:
    """Build the DataZone client, assuming assumeRoleArn first if the caller set one.

    See MdaaDatazoneFormTypeProps.assumeRoleArn (lib/form-type.ts) for why this
    cross-account hop exists and what role it targets.
    """
    assume_role_arn = resource_config.get("assumeRoleArn")
    if not assume_role_arn:
        return boto3.client("datazone", config=boto_config)

    owning_project_id = resource_config.get("owningProjectId", "")
    # RoleSessionName is limited to 64 chars from [\w+=,.@-]; including the owning project lets
    # the domain account's CloudTrail attribute the assumed-role call to a member account/project
    # instead of every cross-account call showing up identically. Python's \w matches Unicode
    # word characters by default, wider than AWS's own ASCII-only validation for this field, so
    # an explicit ASCII class is used here instead of \w.
    session_name = re.sub(r"[^A-Za-z0-9_+=,.@-]", "-", f"datazoneformtype-{owning_project_id}")[:64]

    sts_client = boto3.client("sts", config=boto_config)
    credentials = sts_client.assume_role(
        RoleArn=assume_role_arn,
        RoleSessionName=session_name,
    )["Credentials"]
    return boto3.client(
        "datazone",
        config=boto_config,
        aws_access_key_id=credentials["AccessKeyId"],
        aws_secret_access_key=credentials["SecretAccessKey"],
        aws_session_token=credentials["SessionToken"],
    )


def get_required_param(resource_config, param_name):
    """Get required parameter or raise descriptive error."""
    value = resource_config.get(param_name)
    if value is None:
        raise ValueError(f"Unable to parse {param_name} from event.")
    return value


def build_smithy_model(domain_id, model_structure):
    """Assemble the full Smithy model, prepending the namespace.

    The DataZone form type namespace must equal the domain ID, but Smithy does not
    allow hyphens in namespaces while domain IDs may contain them (e.g. dzd-abc123).
    Replace hyphens with underscores so the namespace parses and matches the domain.
    """
    namespace = domain_id.replace("-", "_")
    return f"namespace {namespace}\n\n{model_structure}"


def get_owning_project(client, domain_id, form_name):
    """Return the owning project id of an existing form type, or None if it doesn't exist.

    Form type names are domain-scoped, so callers check ownership before mutating a name.
    """
    try:
        response = call_datazone(client.get_form_type, domainIdentifier=domain_id, formTypeIdentifier=form_name)
        return response.get("owningProjectId")
    except client.exceptions.ResourceNotFoundException:
        return None


def create_form_type(client, resource_config, previous_owner=None):
    """Create (or add a new revision of) the form type, only if no other project owns the name.

    previous_owner is the owning project from the prior properties of an Update, if any.
    """
    domain_id = get_required_param(resource_config, "domainId")
    owning_project_id = get_required_param(resource_config, "owningProjectId")
    form_name = get_required_param(resource_config, "formName")
    model_structure = get_required_param(resource_config, "modelStructure")

    existing_owner = get_owning_project(client, domain_id, form_name)
    if existing_owner is not None and existing_owner != owning_project_id:
        if existing_owner == previous_owner:
            # The owning project changed (e.g. the project was replaced) while the form still
            # exists under the old one; DataZone can't transfer a form type between projects.
            raise ValueError(
                f"Form type '{form_name}' is owned by project '{existing_owner}' and cannot move to project "
                f"'{owning_project_id}': DataZone form types cannot change owner. Remove the form from "
                "metadataForms and deploy, then add it back."
            )
        raise ValueError(
            f"Form type '{form_name}' already exists in domain '{domain_id}' owned by project "
            f"'{existing_owner}', not '{owning_project_id}'. Metadata form type names are "
            "domain-scoped: choose a different name, or declare the form under the project that "
            "already owns it."
        )

    kwargs = {
        "domainIdentifier": domain_id,
        "name": form_name,
        "owningProjectIdentifier": owning_project_id,
        "model": {"smithy": build_smithy_model(domain_id, model_structure)},
        "status": resource_config.get("status", "ENABLED"),
    }
    description = resource_config.get("description")
    if description:
        kwargs["description"] = description

    response = call_datazone(client.create_form_type, **kwargs)
    logger.info(f"Created form type {form_name}: revision {response.get('revision')}")
    return response


def delete_form_type(client, resource_config):
    """Delete the form type. Never fails the stack — deletion is best-effort."""
    domain_id = resource_config.get("domainId")
    owning_project_id = resource_config.get("owningProjectId")
    form_name = resource_config.get("formName")
    if not domain_id or not form_name:
        logger.warning("Missing domainId/formName on delete; nothing to do.")
        return
    try:
        # Only delete a form this project still owns. The check is inside the try so a
        # GetFormType error (throttling, missing permission) can't block teardown either.
        existing_owner = get_owning_project(client, domain_id, form_name)
        if existing_owner is None:
            logger.info(f"Form type {form_name} already deleted")
            return
        if owning_project_id and existing_owner != owning_project_id:
            logger.warning(
                f"Form type {form_name} is now owned by project {existing_owner}, not "
                f"{owning_project_id}; skipping delete."
            )
            return
        call_datazone(client.delete_form_type, domainIdentifier=domain_id, formTypeIdentifier=form_name)
        logger.info(f"Deleted form type {form_name}")
    except client.exceptions.ResourceNotFoundException:
        logger.info(f"Form type {form_name} already deleted")
    except Exception as e:  # noqa: BLE001 - deletion must not block stack teardown
        logger.warning(f"Failed to delete form type {form_name}: {e}")


def lambda_handler(event, context):
    """Handle CloudFormation custom resource events for a DataZone form type."""
    logger.info(f"RequestType: {event.get('RequestType')}")
    request_type = event["RequestType"]
    resource_config = event["ResourceProperties"]

    domain_id = resource_config.get("domainId")
    owning_project_id = resource_config.get("owningProjectId")
    form_name = resource_config.get("formName")
    # Identity is domain + owning project + name: names are domain-scoped, so without the project
    # two projects declaring the same name would share a physical id.
    expected_physical_id = f"{domain_id}:{owning_project_id}:{form_name}"

    if request_type == "Create":
        response = create_form_type(get_datazone_client(resource_config), resource_config)
        physical_resource_id = expected_physical_id

    elif request_type == "Update":
        previous_owner = event.get("OldResourceProperties", {}).get("owningProjectId")
        response = create_form_type(get_datazone_client(resource_config), resource_config, previous_owner)
        # A changed domain or name yields a new physical id, so CloudFormation deletes the old form
        # after this update succeeds. A changed owning project can't be handled that way (the name
        # is still taken), which create_form_type reports. An unchanged id is a new revision.
        physical_resource_id = expected_physical_id

    elif request_type == "Delete":
        # A failed Create is rolled back with a generated physical id; deleting by name then
        # would remove a pre-existing form type with the same name.
        if event["PhysicalResourceId"] == expected_physical_id:
            try:
                # Deletion must not block stack teardown: a cross-account assumeRoleArn target
                # (the domain account's custom-resource role) can itself already be gone -- e.g.
                # the domain account's stack was torn down first -- in which case AssumeRole
                # fails before delete_form_type's own best-effort handling ever runs.
                client = get_datazone_client(resource_config)
            except Exception as e:  # noqa: BLE001 - deletion must not block stack teardown
                logger.warning(f"Failed to acquire DataZone client for delete of {form_name}: {e}")
            else:
                delete_form_type(client, resource_config)
        else:
            logger.info(f"Physical id {event['PhysicalResourceId']} not issued by this resource; skipping delete")
        response = {}
        # Echo the incoming id; changing it on Delete leaves the stack stuck in ROLLBACK_FAILED.
        physical_resource_id = event["PhysicalResourceId"]

    else:
        raise ValueError(f"Unsupported RequestType: {request_type}")

    return {
        "PhysicalResourceId": physical_resource_id,
        "Data": {
            "formName": form_name or "",
            "revision": str(response.get("revision", "")),
        },
    }
