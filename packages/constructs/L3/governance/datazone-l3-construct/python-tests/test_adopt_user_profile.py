"""Tests for DataZone Adopt User Profile Lambda function."""
import pytest
from unittest.mock import patch, MagicMock
from botocore.exceptions import ClientError
import adopt_user_profile

DOMAIN_ID = 'dzd-123'
ROLE_ARN = 'arn:aws:iam::111111111111:role/custom-resource-role'
STACK_ID = 'arn:aws:cloudformation:us-east-1:222222222222:stack/test-stack/guid'
LOGICAL_ID = 'customresourceuserprofile330A0FB2'


class ResourceNotFoundException(Exception):
    """Stand-in for datazone_client.exceptions.ResourceNotFoundException."""


def _datazone_client():
    client = MagicMock()
    client.exceptions.ResourceNotFoundException = ResourceNotFoundException
    return client


def _cfn_client(resource_status=None, physical_id='dzd-123|profile-id'):
    """CloudFormation client whose describe_stack_resource reports the native profile's state.
    resource_status=None means the native profile is not in the stack."""
    client = MagicMock()
    client.exceptions.ClientError = ClientError
    if resource_status is None:
        client.describe_stack_resource.side_effect = ClientError(
            {'Error': {'Code': 'ValidationError', 'Message': f'Resource {LOGICAL_ID} does not exist for stack test-stack'}},
            'DescribeStackResource',
        )
    else:
        client.describe_stack_resource.return_value = {
            'StackResourceDetail': {'ResourceStatus': resource_status, 'PhysicalResourceId': physical_id}
        }
    return client


def _event(request_type='Create', physical_resource_id=None, **overrides):
    props = {'domainIdentifier': DOMAIN_ID, 'userIdentifier': ROLE_ARN, 'profileLogicalId': LOGICAL_ID}
    props.update(overrides)
    event = {'RequestType': request_type, 'StackId': STACK_ID, 'ResourceProperties': {k: v for k, v in props.items() if v is not None}}
    if physical_resource_id is not None:
        event['PhysicalResourceId'] = physical_resource_id
    return event


def _physical_id(status):
    return f'{DOMAIN_ID}#{ROLE_ARN}#{status}'


def _invoke(event, lambda_context, datazone_client, cfn_client):
    with patch('adopt_user_profile.datazone_client', datazone_client), patch('adopt_user_profile.cfn_client', cfn_client):
        return adopt_user_profile.lambda_handler(event, lambda_context)


@patch('adopt_user_profile.time.sleep')
class TestAdoptUserProfile:
    """Test cases for adopt_user_profile Lambda function."""

    def test_deactivates_activated_orphan(self, mock_sleep, aws_credentials, lambda_context):
        """An ACTIVATED profile not owned by the stack is deactivated so the native resource adopts it."""
        datazone = _datazone_client()
        datazone.get_user_profile.return_value = {'id': 'profile-orphan', 'status': 'ACTIVATED'}
        cfn = _cfn_client(resource_status=None)

        result = _invoke(_event(), lambda_context, datazone, cfn)

        cfn.describe_stack_resource.assert_called_once_with(StackName=STACK_ID, LogicalResourceId=LOGICAL_ID)
        datazone.get_user_profile.assert_called_once_with(domainIdentifier=DOMAIN_ID, userIdentifier=ROLE_ARN, type='IAM')
        datazone.update_user_profile.assert_called_once_with(
            domainIdentifier=DOMAIN_ID, userIdentifier=ROLE_ARN, type='IAM', status='DEACTIVATED'
        )
        assert result == {'Status': '200', 'PhysicalResourceId': _physical_id('ACTIVATED'), 'Data': {'status': 'ACTIVATED'}}

    def test_leaves_deactivated_orphan(self, mock_sleep, aws_credentials, lambda_context):
        """A DEACTIVATED orphan (left by a native delete) is already adoptable — no update."""
        datazone = _datazone_client()
        datazone.get_user_profile.return_value = {'id': 'profile-orphan', 'status': 'DEACTIVATED'}

        result = _invoke(_event(), lambda_context, datazone, _cfn_client(resource_status=None))

        datazone.update_user_profile.assert_not_called()
        assert result == {'Status': '200', 'PhysicalResourceId': _physical_id('ACTIVATED'), 'Data': {'status': 'ACTIVATED'}}

    @pytest.mark.parametrize('status', ['NOT_ASSIGNED', 'ASSIGNED'])
    def test_not_assigned_orphan_targets_assigned_without_update(self, mock_sleep, status, aws_credentials, lambda_context):
        """A NOT_ASSIGNED/ASSIGNED orphan (never activated, e.g. the custom-resource role's profile) is
        left as-is: the native resource must itself request ASSIGNED, since calling update first (or
        requesting the wrong status) creates a duplicate profile instead of adopting this one."""
        datazone = _datazone_client()
        datazone.get_user_profile.return_value = {'id': 'profile-orphan', 'status': status}

        result = _invoke(_event(), lambda_context, datazone, _cfn_client(resource_status=None))

        datazone.update_user_profile.assert_not_called()
        assert result == {'Status': '200', 'PhysicalResourceId': _physical_id('ASSIGNED'), 'Data': {'status': 'ASSIGNED'}}

    def test_no_existing_profile(self, mock_sleep, aws_credentials, lambda_context):
        """No existing profile: nothing to adopt, the native resource creates it."""
        datazone = _datazone_client()
        datazone.get_user_profile.side_effect = ResourceNotFoundException()

        result = _invoke(_event(), lambda_context, datazone, _cfn_client(resource_status=None))

        datazone.update_user_profile.assert_not_called()
        assert result == {'Status': '200', 'PhysicalResourceId': _physical_id('ACTIVATED'), 'Data': {'status': 'ACTIVATED'}}

    @pytest.mark.parametrize('resource_status', ['CREATE_COMPLETE', 'UPDATE_COMPLETE', 'UPDATE_IN_PROGRESS'])
    def test_skips_profile_owned_by_stack_without_querying_live_status(self, mock_sleep, resource_status, aws_credentials, lambda_context):
        """Upgrade/redeploy: the stack already owns the native profile, so it must not be
        deactivated. This resource's own first-ever invocation for this profile (RequestType
        Create) carries no incoming physical id, and the native resource already existing means
        this profile predates every version of this fix -- so it defaults to ACTIVATED, today's
        hardcoded behavior for existing stacks, without reading live state at all (it must not
        be re-derived -- see module docstring), so the very first deploy of this fix doesn't
        change the property."""
        datazone = _datazone_client()

        result = _invoke(_event(), lambda_context, datazone, _cfn_client(resource_status=resource_status))

        datazone.get_user_profile.assert_not_called()
        datazone.update_user_profile.assert_not_called()
        assert result == {'Status': '200', 'PhysicalResourceId': _physical_id('ACTIVATED'), 'Data': {'status': 'ACTIVATED'}}

    @pytest.mark.parametrize('status', ['ACTIVATED', 'ASSIGNED'])
    def test_owned_by_stack_recovers_previous_status_from_physical_id(self, mock_sleep, status, aws_credentials, lambda_context):
        """An owned profile whose last-returned status is recoverable from the incoming physical id
        keeps targeting that same status, not the ACTIVATED default -- otherwise a profile already
        adopted to ASSIGNED would regress to requesting the invalid ASSIGNED -> ACTIVATED transition
        the next time this resource happens to run again."""
        datazone = _datazone_client()

        result = _invoke(
            _event(request_type='Update', physical_resource_id=_physical_id(status)),
            lambda_context,
            datazone,
            _cfn_client(resource_status='UPDATE_COMPLETE'),
        )

        datazone.get_user_profile.assert_not_called()
        datazone.update_user_profile.assert_not_called()
        assert result == {'Status': '200', 'PhysicalResourceId': _physical_id(status), 'Data': {'status': status}}

    @pytest.mark.parametrize('garbage_physical_id', ['guid-from-before-this-scheme-existed', ''])
    @pytest.mark.parametrize('live_status,expected', [('ACTIVATED', 'ACTIVATED'), ('DEACTIVATED', 'ACTIVATED'), ('ASSIGNED', 'ASSIGNED'), ('NOT_ASSIGNED', 'ASSIGNED')])
    def test_owned_by_stack_update_with_unrecoverable_id_reads_live_state_once(
        self, mock_sleep, live_status, expected, garbage_physical_id, aws_credentials, lambda_context
    ):
        """An owned profile already adopted by an earlier release of this fix (before this
        PhysicalResourceId scheme existed) has no recoverable status either, but on Update
        (this resource has run before) ACTIVATED is not a safe default -- that earlier release
        may have already corrected it to ASSIGNED, matching the current template, and blindly
        defaulting to ACTIVATED would make this resource itself introduce the property change
        it exists to avoid. Live state is read once instead, matching what that release would
        have returned, so it's a no-op against the already-correct current template."""
        datazone = _datazone_client()
        datazone.get_user_profile.return_value = {'id': 'profile-owned', 'status': live_status}

        result = _invoke(
            _event(physical_resource_id=garbage_physical_id, request_type='Update'),
            lambda_context,
            datazone,
            _cfn_client(resource_status='UPDATE_COMPLETE'),
        )

        datazone.get_user_profile.assert_called_once_with(domainIdentifier=DOMAIN_ID, userIdentifier=ROLE_ARN, type='IAM')
        datazone.update_user_profile.assert_not_called()
        assert result == {'Status': '200', 'PhysicalResourceId': _physical_id(expected), 'Data': {'status': expected}}

    def test_owned_by_stack_update_with_unrecoverable_id_and_no_live_profile_defaults_to_activated(
        self, mock_sleep, aws_credentials, lambda_context
    ):
        """If the earlier release never actually got far enough to create a live profile either,
        there's nothing to read live state from; falls back to ACTIVATED like a genuinely fresh
        profile would."""
        datazone = _datazone_client()
        datazone.get_user_profile.side_effect = ResourceNotFoundException()

        result = _invoke(
            _event(physical_resource_id='guid-from-before-this-scheme-existed', request_type='Update'),
            lambda_context,
            datazone,
            _cfn_client(resource_status='UPDATE_COMPLETE'),
        )

        datazone.update_user_profile.assert_not_called()
        assert result == {'Status': '200', 'PhysicalResourceId': _physical_id('ACTIVATED'), 'Data': {'status': 'ACTIVATED'}}

    @pytest.mark.parametrize('resource_status', ['CREATE_FAILED', 'DELETE_COMPLETE'])
    def test_not_owned_statuses_still_adopt(self, mock_sleep, resource_status, aws_credentials, lambda_context):
        """A native profile that failed to create or was deleted is not owned; the orphan is adopted."""
        datazone = _datazone_client()
        datazone.get_user_profile.return_value = {'id': 'profile-orphan', 'status': 'ACTIVATED'}

        _invoke(_event(), lambda_context, datazone, _cfn_client(resource_status=resource_status))

        datazone.update_user_profile.assert_called_once()

    def test_update_request_follows_same_path(self, mock_sleep, aws_credentials, lambda_context):
        datazone = _datazone_client()
        datazone.get_user_profile.return_value = {'id': 'profile-orphan', 'status': 'ACTIVATED'}

        _invoke(_event('Update'), lambda_context, datazone, _cfn_client(resource_status=None))

        datazone.update_user_profile.assert_called_once()

    def test_delete_is_noop(self, mock_sleep, aws_credentials, lambda_context):
        datazone = _datazone_client()
        cfn = _cfn_client(resource_status=None)

        result = _invoke(_event('Delete'), lambda_context, datazone, cfn)

        cfn.describe_stack_resource.assert_not_called()
        datazone.get_user_profile.assert_not_called()
        datazone.update_user_profile.assert_not_called()
        assert result == {'Status': '200'}

    def test_unexpected_cfn_error_raises(self, mock_sleep, aws_credentials, lambda_context):
        cfn = MagicMock()
        cfn.exceptions.ClientError = ClientError
        cfn.describe_stack_resource.side_effect = ClientError(
            {'Error': {'Code': 'AccessDenied', 'Message': 'denied'}}, 'DescribeStackResource'
        )
        with pytest.raises(ClientError):
            _invoke(_event(), lambda_context, _datazone_client(), cfn)

    @pytest.mark.parametrize(
        'missing, message',
        [
            ('domainIdentifier', 'Unable to parse domainIdentifier from event'),
            ('userIdentifier', 'Unable to parse userIdentifier from event'),
            ('profileLogicalId', 'Unable to parse profileLogicalId from event'),
        ],
    )
    def test_missing_property_raises(self, mock_sleep, missing, message, aws_credentials, lambda_context):
        with pytest.raises(Exception, match=message):
            _invoke(_event(**{missing: None}), lambda_context, _datazone_client(), _cfn_client())
