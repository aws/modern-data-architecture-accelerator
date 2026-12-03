"""Tests for AgentCore Log Protection custom resource handler."""
import json
from unittest.mock import MagicMock, patch

import log_protection
import pytest
from botocore.exceptions import ClientError


def _mock_paginator(mock_client, pages_sequence):
    """Helper to mock get_paginator for describe_log_groups.

    pages_sequence: list of lists-of-pages. Each outer item is one paginate() call.
    e.g. [[{'logGroups': []}], [{'logGroups': [{'logGroupName': 'x'}]}]]
    means first paginate() returns one page with no groups, second returns one page with one group.
    """
    paginator = MagicMock()
    paginator.paginate.side_effect = pages_sequence
    mock_client.get_paginator.return_value = paginator
    return paginator


TEST_RUNTIME_ID = 'my_org_dev__749d67db-QQHgbo7Noj'
TEST_KMS_KEY_ARN = 'arn:aws:kms:us-east-2:123456789012:key/test-key-id'
TEST_LOG_GROUP_DEFAULT = f'/aws/bedrock-agentcore/runtimes/{TEST_RUNTIME_ID}-DEFAULT'
TEST_LOG_GROUP_ENDPOINT = f'/aws/bedrock-agentcore/runtimes/{TEST_RUNTIME_ID}-endpoint123'


@patch('log_protection.logs_client')
def test_create_discovers_and_protects_log_groups(mock_client, aws_credentials, lambda_context):
    """Test Create discovers log groups and applies protections."""
    _mock_paginator(mock_client, [
        [{'logGroups': [
            {'logGroupName': TEST_LOG_GROUP_DEFAULT},
            {'logGroupName': TEST_LOG_GROUP_ENDPOINT},
        ]}],
    ])

    policy = json.dumps({'Name': 'test', 'Version': '2021-06-01', 'Statement': []})
    event = {
        'RequestType': 'Create',
        'ResourceProperties': {
            'runtimeId': TEST_RUNTIME_ID,
            'kmsKeyArn': TEST_KMS_KEY_ARN,
            'retentionDays': '90',
            'dataProtectionPolicy': policy,
        },
    }

    result = log_protection.lambda_handler(event, lambda_context)

    assert result['Status'] == '200'
    assert mock_client.associate_kms_key.call_count == 2
    assert mock_client.put_retention_policy.call_count == 2
    assert mock_client.put_data_protection_policy.call_count == 2

    mock_client.associate_kms_key.assert_any_call(
        logGroupName=TEST_LOG_GROUP_DEFAULT, kmsKeyId=TEST_KMS_KEY_ARN
    )
    mock_client.put_retention_policy.assert_any_call(
        logGroupName=TEST_LOG_GROUP_DEFAULT, retentionInDays=90
    )


@patch('log_protection.logs_client')
def test_create_without_kms_skips_encryption(mock_client, aws_credentials, lambda_context):
    """Test Create without kmsKeyArn skips associate_kms_key."""
    _mock_paginator(mock_client, [
        [{'logGroups': [{'logGroupName': TEST_LOG_GROUP_DEFAULT}]}],
    ])

    event = {
        'RequestType': 'Create',
        'ResourceProperties': {
            'runtimeId': TEST_RUNTIME_ID,
            'retentionDays': '30',
        },
    }

    result = log_protection.lambda_handler(event, lambda_context)

    assert result['Status'] == '200'
    mock_client.associate_kms_key.assert_not_called()
    mock_client.put_retention_policy.assert_called_once()


@patch('log_protection.logs_client')
@patch('log_protection.time.sleep')
def test_create_retries_discovery(mock_sleep, mock_client, aws_credentials, lambda_context):
    """Test Create retries when log groups are not immediately available."""
    _mock_paginator(mock_client, [
        [{'logGroups': []}],
        [{'logGroups': []}],
        [{'logGroups': [{'logGroupName': TEST_LOG_GROUP_DEFAULT}]}],
    ])

    event = {
        'RequestType': 'Create',
        'ResourceProperties': {
            'runtimeId': TEST_RUNTIME_ID,
            'kmsKeyArn': TEST_KMS_KEY_ARN,
        },
    }

    result = log_protection.lambda_handler(event, lambda_context)

    assert result['Status'] == '200'
    paginator = mock_client.get_paginator.return_value
    assert paginator.paginate.call_count == 3
    assert mock_sleep.call_count == 2
    mock_client.associate_kms_key.assert_called_once()


@patch('log_protection.logs_client')
@patch('log_protection.time.sleep')
def test_create_raises_when_no_log_groups_found(mock_sleep, mock_client, aws_credentials, lambda_context):
    """Test Create raises RuntimeError after max retries with no log groups."""
    paginator = MagicMock()
    paginator.paginate.return_value = [{'logGroups': []}]
    mock_client.get_paginator.return_value = paginator

    event = {
        'RequestType': 'Create',
        'ResourceProperties': {
            'runtimeId': TEST_RUNTIME_ID,
            'kmsKeyArn': TEST_KMS_KEY_ARN,
        },
    }

    with pytest.raises(RuntimeError, match="No log groups found"):
        log_protection.lambda_handler(event, lambda_context)


@patch('log_protection.logs_client')
def test_delete_disassociates_kms(mock_client, aws_credentials, lambda_context):
    """Test Delete disassociates KMS key from discovered log groups."""
    _mock_paginator(mock_client, [
        [{'logGroups': [{'logGroupName': TEST_LOG_GROUP_DEFAULT}]}],
    ])

    event = {
        'RequestType': 'Delete',
        'ResourceProperties': {
            'runtimeId': TEST_RUNTIME_ID,
            'kmsKeyArn': TEST_KMS_KEY_ARN,
        },
    }

    result = log_protection.lambda_handler(event, lambda_context)

    assert result['Status'] == '200'
    mock_client.disassociate_kms_key.assert_called_once_with(logGroupName=TEST_LOG_GROUP_DEFAULT)


@patch('log_protection.logs_client')
def test_delete_handles_missing_log_group(mock_client, aws_credentials, lambda_context):
    """Test Delete gracefully handles exceptions."""
    _mock_paginator(mock_client, [
        [{'logGroups': [{'logGroupName': TEST_LOG_GROUP_DEFAULT}]}],
    ])
    mock_client.disassociate_kms_key.side_effect = Exception("ResourceNotFoundException")

    event = {
        'RequestType': 'Delete',
        'ResourceProperties': {
            'runtimeId': TEST_RUNTIME_ID,
            'kmsKeyArn': TEST_KMS_KEY_ARN,
        },
    }

    result = log_protection.lambda_handler(event, lambda_context)
    assert result['Status'] == '200'


def test_unexpected_request_type_raises(aws_credentials, lambda_context):
    """Test unexpected RequestType raises ValueError."""
    event = {
        'RequestType': 'Invalid',
        'ResourceProperties': {
            'runtimeId': TEST_RUNTIME_ID,
        },
    }

    with pytest.raises(ValueError, match="Unexpected RequestType: Invalid"):
        log_protection.lambda_handler(event, lambda_context)


@patch('log_protection.logs_client')
def test_update_behaves_like_create(mock_client, aws_credentials, lambda_context):
    """Test Update applies protections same as Create."""
    _mock_paginator(mock_client, [
        [{'logGroups': [{'logGroupName': TEST_LOG_GROUP_DEFAULT}]}],
    ])

    event = {
        'RequestType': 'Update',
        'ResourceProperties': {
            'runtimeId': TEST_RUNTIME_ID,
            'kmsKeyArn': TEST_KMS_KEY_ARN,
        },
    }

    result = log_protection.lambda_handler(event, lambda_context)

    assert result['Status'] == '200'
    mock_client.associate_kms_key.assert_called_once()


def _create_event(expected_qualifiers, kms_key_arn=TEST_KMS_KEY_ARN):
    properties = {
        'runtimeId': TEST_RUNTIME_ID,
        'expectedQualifiers': json.dumps(expected_qualifiers),
    }
    if kms_key_arn:
        properties['kmsKeyArn'] = kms_key_arn
    return {'RequestType': 'Create', 'ResourceProperties': properties}


@patch('log_protection.logs_client')
def test_expected_groups_present_are_not_created(mock_client, aws_credentials, lambda_context):
    """Expected qualifier groups that already exist are protected and not recreated."""
    _mock_paginator(mock_client, [
        [{'logGroups': [
            {'logGroupName': TEST_LOG_GROUP_DEFAULT},
            {'logGroupName': TEST_LOG_GROUP_ENDPOINT},
        ]}],
    ])

    result = log_protection.lambda_handler(_create_event(['DEFAULT', 'endpoint123']), lambda_context)

    assert result['Status'] == '200'
    mock_client.create_log_group.assert_not_called()
    assert mock_client.associate_kms_key.call_count == 2
    mock_client.associate_kms_key.assert_any_call(logGroupName=TEST_LOG_GROUP_DEFAULT, kmsKeyId=TEST_KMS_KEY_ARN)
    mock_client.associate_kms_key.assert_any_call(logGroupName=TEST_LOG_GROUP_ENDPOINT, kmsKeyId=TEST_KMS_KEY_ARN)


@patch('log_protection.logs_client')
def test_missing_endpoint_group_is_created_and_protected(mock_client, aws_credentials, lambda_context):
    """A named endpoint's group, which the service creates only on first invoke, is created with the CMK."""
    _mock_paginator(mock_client, [
        [{'logGroups': [{'logGroupName': TEST_LOG_GROUP_DEFAULT}]}],
    ])
    policy = json.dumps({'Name': 'test', 'Version': '2021-06-01', 'Statement': []})
    event = _create_event(['DEFAULT', 'endpoint123'])
    event['ResourceProperties']['retentionDays'] = '30'
    event['ResourceProperties']['dataProtectionPolicy'] = policy

    result = log_protection.lambda_handler(event, lambda_context)

    assert result['Status'] == '200'
    assert json.loads(result['Data']['LogGroups']) == [TEST_LOG_GROUP_DEFAULT, TEST_LOG_GROUP_ENDPOINT]
    mock_client.create_log_group.assert_called_once_with(
        logGroupName=TEST_LOG_GROUP_ENDPOINT, kmsKeyId=TEST_KMS_KEY_ARN
    )
    mock_client.associate_kms_key.assert_any_call(
        logGroupName=TEST_LOG_GROUP_ENDPOINT, kmsKeyId=TEST_KMS_KEY_ARN
    )
    mock_client.put_retention_policy.assert_any_call(
        logGroupName=TEST_LOG_GROUP_ENDPOINT, retentionInDays=30
    )
    mock_client.put_data_protection_policy.assert_any_call(
        logGroupIdentifier=TEST_LOG_GROUP_ENDPOINT, policyDocument=policy
    )


@patch('log_protection.logs_client')
def test_missing_group_created_without_kms_when_no_key(mock_client, aws_credentials, lambda_context):
    """Without a CMK the missing group is created with no kmsKeyId."""
    _mock_paginator(mock_client, [
        [{'logGroups': [{'logGroupName': TEST_LOG_GROUP_DEFAULT}]}],
    ])

    log_protection.lambda_handler(_create_event(['DEFAULT', 'endpoint123'], kms_key_arn=None), lambda_context)

    mock_client.create_log_group.assert_called_once_with(logGroupName=TEST_LOG_GROUP_ENDPOINT)
    mock_client.associate_kms_key.assert_not_called()


@patch('log_protection.logs_client')
def test_concurrently_created_group_is_still_protected(mock_client, aws_credentials, lambda_context):
    """If the service creates the group between discovery and creation, protections still apply."""
    _mock_paginator(mock_client, [
        [{'logGroups': [{'logGroupName': TEST_LOG_GROUP_DEFAULT}]}],
    ])
    mock_client.create_log_group.side_effect = ClientError(
        {'Error': {'Code': 'ResourceAlreadyExistsException', 'Message': 'exists'}}, 'CreateLogGroup'
    )

    result = log_protection.lambda_handler(_create_event(['DEFAULT', 'endpoint123']), lambda_context)

    assert result['Status'] == '200'
    mock_client.associate_kms_key.assert_any_call(
        logGroupName=TEST_LOG_GROUP_ENDPOINT, kmsKeyId=TEST_KMS_KEY_ARN
    )


@patch('log_protection.logs_client')
def test_create_log_group_failure_fails_the_deployment(mock_client, aws_credentials, lambda_context):
    """Any other CreateLogGroup error propagates rather than leaving the group unprotected."""
    _mock_paginator(mock_client, [
        [{'logGroups': [{'logGroupName': TEST_LOG_GROUP_DEFAULT}]}],
    ])
    mock_client.create_log_group.side_effect = ClientError(
        {'Error': {'Code': 'AccessDeniedException', 'Message': 'denied'}}, 'CreateLogGroup'
    )

    with pytest.raises(ClientError):
        log_protection.lambda_handler(_create_event(['DEFAULT', 'endpoint123']), lambda_context)


@patch('log_protection.logs_client')
def test_no_expected_qualifiers_creates_nothing(mock_client, aws_credentials, lambda_context):
    """Without expectedQualifiers only discovered groups are protected."""
    _mock_paginator(mock_client, [
        [{'logGroups': [{'logGroupName': TEST_LOG_GROUP_DEFAULT}]}],
    ])
    event = {
        'RequestType': 'Create',
        'ResourceProperties': {'runtimeId': TEST_RUNTIME_ID, 'kmsKeyArn': TEST_KMS_KEY_ARN},
    }

    log_protection.lambda_handler(event, lambda_context)

    mock_client.create_log_group.assert_not_called()
    mock_client.associate_kms_key.assert_called_once_with(
        logGroupName=TEST_LOG_GROUP_DEFAULT, kmsKeyId=TEST_KMS_KEY_ARN
    )


@patch('log_protection.logs_client')
def test_update_with_expected_qualifiers_creates_missing_group(mock_client, aws_credentials, lambda_context):
    """An upgrade adds expectedQualifiers, so CloudFormation sends Update; the missing group is still created."""
    _mock_paginator(mock_client, [
        [{'logGroups': [{'logGroupName': TEST_LOG_GROUP_DEFAULT}]}],
    ])
    event = _create_event(['DEFAULT', 'endpoint123'])
    event['RequestType'] = 'Update'

    result = log_protection.lambda_handler(event, lambda_context)

    assert result['Status'] == '200'
    mock_client.create_log_group.assert_called_once_with(
        logGroupName=TEST_LOG_GROUP_ENDPOINT, kmsKeyId=TEST_KMS_KEY_ARN
    )
    mock_client.associate_kms_key.assert_any_call(logGroupName=TEST_LOG_GROUP_ENDPOINT, kmsKeyId=TEST_KMS_KEY_ARN)


@pytest.mark.parametrize(
    'raw, expected',
    [
        (json.dumps(['DEFAULT', 'prod']), ['DEFAULT', 'prod']),
        (['DEFAULT', 'prod'], ['DEFAULT', 'prod']),
        (json.dumps(['DEFAULT', 'prod', 'DEFAULT', 'prod']), ['DEFAULT', 'prod']),
        (json.dumps(['DEFAULT', '', None, 7, 'prod']), ['DEFAULT', 'prod']),
        (json.dumps([]), []),
        ('', []),
        (None, []),
    ],
)
def test_parse_expected_qualifiers(raw, expected):
    """JSON strings and lists are accepted; duplicates, empty and non-string entries are dropped."""
    resource_config = {} if raw is None else {'expectedQualifiers': raw}

    assert log_protection.parse_expected_qualifiers(resource_config) == expected
