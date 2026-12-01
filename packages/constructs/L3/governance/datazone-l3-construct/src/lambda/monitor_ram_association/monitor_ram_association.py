# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

import json
import time
import boto3
import os
from botocore.exceptions import ClientError
import logging
from botocore import config

solution_identifier = os.getenv("USER_AGENT_STRING")
user_agent_extra_param = { "user_agent_extra": solution_identifier }
config = config.Config(**user_agent_extra_param)

ram_client = boto3.client('ram', config=config)

logging.basicConfig(
    format="%(name)s: %(asctime)s | %(levelname)s | %(filename)s:%(lineno)s | %(process)d >>> %(message)s | Function: %(funcName)s | %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
    level=os.environ.get('LOG_LEVEL', 'INFO').upper()
)
logger = logging.getLogger("RAM Association Monitor")


def lambda_handler(event, context):
    logger.info("Starting the function")
    logger.debug(json.dumps(event, indent=2))
    logger.info("Sleeping 30 seconds to allow for IAM permission propagation")
    # nosemgrep
    time.sleep(30)
    if event['RequestType'] == 'Create' or event['RequestType'] == 'Update':
        return handle_create_update(event, context)


def wait_for_association(resource_share_arn: str, association_type: str, **filters: str) -> None:
    """Poll a single RAM resource-share association of the given type until it reaches
    ASSOCIATED. Raises immediately on FAILED instead of polling until the Lambda timeout and
    failing with a generic "Task timed out"."""
    while True:
        response = ram_client.get_resource_share_associations(
            associationType=association_type,
            resourceShareArns=[resource_share_arn],
            **filters,
        )
        associations = response['resourceShareAssociations']
        if len(associations) == 1:
            status = associations[0]['status']
            if status == 'ASSOCIATED':
                logger.info("RAM share %s association is ASSOCIATED", association_type)
                return
            if status == 'FAILED':
                raise RuntimeError(
                    f"RAM share {association_type} association failed: {associations[0].get('statusMessage')}"
                )
        logger.info(json.dumps(response, indent=4, sort_keys=True, default=str))
        logger.info("RAM share %s association not yet ASSOCIATED. Sleeping 5 seconds", association_type)
        time.sleep(5)


def handle_create_update(event, context):

    resource_config = event['ResourceProperties']

    resource_share_arn = resource_config.get('resourceShareArn', None)
    if resource_share_arn is None:
        raise Exception("Unable to parse resourceShareArn from event.")

    associated_entity = resource_config.get('associatedEntity', None)
    if associated_entity is None:
        raise Exception("Unable to parse associatedEntity from event.")

    wait_for_association(resource_share_arn, 'PRINCIPAL', principal=associated_entity)

    # The PRINCIPAL association (the account being attached to the share) can
    # reach ASSOCIATED before the RESOURCE association (the shared resource
    # itself, e.g. a DataZone domain, becoming visible to that account)
    # catches up. Callers that need the resource usable cross-account right
    # after this custom resource returns (e.g. creating a cross-account
    # CfnUserProfile) must wait on the RESOURCE association too, or race it.
    resource_arn = resource_config.get('resourceArn', None)
    if resource_arn is not None:
        wait_for_association(resource_share_arn, 'RESOURCE', resourceArn=resource_arn)

    return {
        "Status": "200",
        "Data": {

        }
    }
