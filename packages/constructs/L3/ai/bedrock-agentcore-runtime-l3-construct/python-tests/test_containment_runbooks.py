"""Tests for the AgentCore Runtime containment runbook scripts."""
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

import pytest
from botocore.exceptions import ClientError, EndpointConnectionError, UnknownServiceError

import check_contained
import has_approvers
import record_containment
import release_gate
import resolve_role_name
import stop_sessions

TAG_KEY = 'mdaa:agentcore:contained-at'
ROLE_NAME = 'test-execution-role'
RUNTIME_ARN = 'arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/test_runtime-abc123'


def _client_error(code):
    return ClientError({'Error': {'Code': code, 'Message': code}}, 'StopRuntimeSession')


def _role(tags=None, max_session_duration=3600):
    role = {'RoleName': ROLE_NAME, 'MaxSessionDuration': max_session_duration}
    if tags is not None:
        role['Tags'] = tags
    return role


def _fmt(when):
    return when.strftime(release_gate.TIMESTAMP_FORMAT)


class TestResolveRoleName:
    @pytest.mark.parametrize(
        'role_arn, expected',
        [
            ('arn:aws:iam::123456789012:role/agent-role', 'agent-role'),
            ('arn:aws:iam::123456789012:role/service/team/agent-role', 'agent-role'),
            ('arn:aws-us-gov:iam::123456789012:role/agent-role', 'agent-role'),
        ],
    )
    def test_returns_last_path_segment(self, role_arn, expected):
        assert resolve_role_name.handler({'RoleArn': role_arn}, None) == {'RoleName': expected}

    @pytest.mark.parametrize(
        'role_arn',
        [
            '',
            '{{resolve:ssm:/path/to/role-arn}}',
            'arn:aws:iam::123456789012:user/someone',
            'arn:aws:s3:::bucket/role/agent-role',
            'agent-role',
        ],
    )
    def test_rejects_anything_but_a_role_arn(self, role_arn):
        with pytest.raises(ValueError, match='is not an IAM role ARN'):
            resolve_role_name.handler({'RoleArn': role_arn}, None)

    def test_rejects_missing_arn(self):
        with pytest.raises(ValueError, match='is not an IAM role ARN'):
            resolve_role_name.handler({}, None)


class TestHasApprovers:
    def test_false_when_approvers_empty(self):
        assert has_approvers.handler({'Approvers': []}, None) == {'HasApprovers': False}

    def test_false_when_approvers_missing(self):
        assert has_approvers.handler({}, None) == {'HasApprovers': False}

    def test_false_when_approvers_are_blank_strings(self):
        assert has_approvers.handler({'Approvers': ['', '  ']}, None) == {'HasApprovers': False}

    def test_true_when_an_approver_is_named(self):
        event = {'Approvers': ['arn:aws:iam::123456789012:role/SecurityLead']}
        assert has_approvers.handler(event, None) == {'HasApprovers': True}


class TestCheckContained:
    POLICY_ARN = 'arn:aws:iam::123456789012:policy/agentcore-containment-test'

    def _iam(self, *pages):
        iam = MagicMock()
        iam.get_paginator.return_value.paginate.return_value = [{'AttachedPolicies': page} for page in pages]
        return iam

    def _event(self, skip_if_contained):
        return {'RoleName': ROLE_NAME, 'PolicyArn': self.POLICY_ARN, 'SkipIfContained': skip_if_contained}

    @pytest.mark.parametrize('skip_if_contained', [False, 'false', 'False', None, ''])
    def test_never_skips_or_calls_iam_without_the_input(self, skip_if_contained):
        with patch('check_contained.boto3.client') as client:
            assert check_contained.handler(self._event(skip_if_contained), None) == {'Skip': False}
        client.assert_not_called()

    @pytest.mark.parametrize('skip_if_contained', [True, 'true', 'True'])
    def test_skips_when_the_containment_policy_is_attached(self, skip_if_contained):
        iam = self._iam(
            [{'PolicyName': 'runtime', 'PolicyArn': 'arn:aws:iam::123456789012:policy/runtime'}],
            [{'PolicyName': 'containment', 'PolicyArn': self.POLICY_ARN}],
        )
        with patch('check_contained.boto3.client', return_value=iam) as client:
            assert check_contained.handler(self._event(skip_if_contained), None) == {'Skip': True}

        client.assert_called_once_with('iam')
        iam.get_paginator.assert_called_once_with('list_attached_role_policies')
        iam.get_paginator.return_value.paginate.assert_called_once_with(RoleName=ROLE_NAME)

    def test_does_not_skip_when_the_containment_policy_is_not_attached(self):
        iam = self._iam([{'PolicyName': 'runtime', 'PolicyArn': 'arn:aws:iam::123456789012:policy/runtime'}], [])
        with patch('check_contained.boto3.client', return_value=iam):
            assert check_contained.handler(self._event('true'), None) == {'Skip': False}

    def test_a_policy_arn_sharing_the_prefix_is_not_a_match(self):
        iam = self._iam([{'PolicyName': 'other', 'PolicyArn': f'{self.POLICY_ARN}-other'}])
        with patch('check_contained.boto3.client', return_value=iam):
            assert check_contained.handler(self._event('true'), None) == {'Skip': False}

    def test_propagates_an_iam_failure(self):
        # The runbook continues to containment when this step fails, so the error must surface, not read as "skip".
        iam = MagicMock()
        iam.get_paginator.return_value.paginate.side_effect = _client_error('AccessDenied')
        with patch('check_contained.boto3.client', return_value=iam):
            with pytest.raises(ClientError):
                check_contained.handler(self._event('true'), None)


class TestCheckContainedDeduplication:
    """With SkipIfEarlierRunActive, a run with approvers also skips while an earlier run on the same terms is active."""

    POLICY_ARN = 'arn:aws:iam::123456789012:policy/agentcore-containment-test'
    DOCUMENT = 'org-dom-mod-agentcore-contain-rt'
    OWN_ID = 'exec-own'
    APPROVER = 'arn:aws:iam::123456789012:role/SecurityLead'
    T0 = datetime(2026, 11, 25, 12, 0, 0, tzinfo=timezone.utc)
    # What the auto-contain rule passes when approvers are configured.
    RULE_INPUTS = {'SkipIfContained': ['true'], 'Approvers': [APPROVER], 'MinRequiredApprovals': ['1']}

    def _run(self, execution_id, seconds, document=None):
        run = {'AutomationExecutionId': execution_id, 'DocumentName': document or self.DOCUMENT}
        if seconds is not None:
            run['ExecutionStartTime'] = self.T0 + timedelta(seconds=seconds)
        return run

    def _clients(self, runs, attached=(), inputs=None):
        """`inputs` maps execution IDs to the parameters they were started with; any other run has the rule's."""
        iam = MagicMock()
        iam.get_paginator.return_value.paginate.return_value = [
            {'AttachedPolicies': [{'PolicyArn': arn} for arn in attached]}
        ]
        ssm = MagicMock()
        ssm.get_paginator.return_value.paginate.return_value = [{'AutomationExecutionMetadataList': runs}]
        ssm.get_automation_execution.side_effect = lambda AutomationExecutionId: {
            'AutomationExecution': {'Parameters': (inputs or {}).get(AutomationExecutionId, self.RULE_INPUTS)}
        }
        return iam, ssm, (lambda service, **_kwargs: iam if service == 'iam' else ssm)

    def _event(self, dedupe=True, approvers=(APPROVER,), min_required=1):
        return {
            'RoleName': ROLE_NAME,
            'PolicyArn': self.POLICY_ARN,
            'SkipIfContained': 'true',
            'SkipIfEarlierRunActive': dedupe,
            'Approvers': list(approvers),
            'MinRequiredApprovals': min_required,
            'DocumentName': self.DOCUMENT,
            'ExecutionId': self.OWN_ID,
        }

    def _skip(self, runs, event=None, inputs=None):
        _iam, ssm, client = self._clients(runs, inputs=inputs)
        with patch('check_contained.boto3.client', side_effect=client):
            return check_contained.handler(event or self._event(), None), ssm

    def test_skips_while_an_earlier_run_on_the_same_terms_is_active(self):
        result, ssm = self._skip([self._run('exec-earlier', 0), self._run(self.OWN_ID, 5)])
        assert result == {'Skip': True}
        ssm.get_paginator.assert_called_once_with('describe_automation_executions')
        ssm.get_paginator.return_value.paginate.assert_called_once_with(
            Filters=[
                {'Key': 'DocumentNamePrefix', 'Values': [self.DOCUMENT]},
                {'Key': 'ExecutionStatus', 'Values': ['Pending', 'InProgress', 'Waiting']},
            ]
        )
        ssm.get_automation_execution.assert_called_once_with(AutomationExecutionId='exec-earlier')

    def test_reads_the_inputs_of_earlier_runs_only(self):
        runs = [self._run('exec-earlier', 0), self._run(self.OWN_ID, 5), self._run('exec-later', 10)]
        _result, ssm = self._skip(runs, inputs={'exec-earlier': {'Approvers': [self.APPROVER]}})
        ssm.get_automation_execution.assert_called_once_with(AutomationExecutionId='exec-earlier')

    def test_goes_on_when_it_is_the_earliest_active_run(self):
        result, _ssm = self._skip([self._run(self.OWN_ID, 0), self._run('exec-later', 5)])
        assert result == {'Skip': False}

    def test_exactly_one_of_two_runs_started_together_goes_on(self):
        runs = [self._run('exec-a', 0), self._run('exec-b', 0)]
        decisions = {
            own: self._skip(runs, event={**self._event(), 'ExecutionId': own})[0]['Skip']
            for own in ('exec-a', 'exec-b')
        }
        assert decisions == {'exec-a': False, 'exec-b': True}

    @pytest.mark.parametrize('approvers', [(), ('', '  ')])
    def test_a_run_without_approvers_never_skips_for_another_run(self, approvers):
        # It attaches within seconds, so there is no queue to protect, and an earlier run still waiting for its
        # own approvers must not hold back a configuration that says "contain immediately".
        result, ssm = self._skip(
            [self._run('exec-earlier', 0), self._run(self.OWN_ID, 5)], event=self._event(approvers=approvers)
        )
        assert result == {'Skip': False}
        ssm.get_paginator.assert_not_called()

    def test_a_waiting_run_started_by_hand_without_skip_if_contained_does_not_hold_it_back(self):
        # Started by hand on the same approvers, it may still be rejected; the rule's run asks on its own.
        inputs = {'exec-manual': {'Approvers': [self.APPROVER], 'MinRequiredApprovals': ['1']}}
        result, _ssm = self._skip([self._run('exec-manual', 0), self._run(self.OWN_ID, 5)], inputs=inputs)
        assert result == {'Skip': False}

    @pytest.mark.parametrize(
        'earlier_inputs',
        [
            {'SkipIfContained': ['true'], 'Approvers': ['arn:aws:iam::123456789012:role/Other']},
            {'SkipIfContained': ['true'], 'Approvers': ['arn:aws:iam::123456789012:role/SecurityLead', 'Other']},
            {
                'SkipIfContained': ['true'],
                'Approvers': ['arn:aws:iam::123456789012:role/SecurityLead'],
                'MinRequiredApprovals': ['2'],
            },
            {'SkipIfContained': ['true']},
        ],
    )
    def test_an_earlier_run_on_other_approval_terms_does_not_hold_it_back(self, earlier_inputs):
        inputs = {'exec-earlier': earlier_inputs}
        result, _ssm = self._skip([self._run('exec-earlier', 0), self._run(self.OWN_ID, 5)], inputs=inputs)
        assert result == {'Skip': False}

    def test_inputs_left_out_take_the_runbook_defaults_and_approver_order_does_not_matter(self):
        # Parameters holds only what was supplied at start, so a missing MinRequiredApprovals means 1.
        event = self._event(approvers=('b-approver', 'a-approver'))
        inputs = {'exec-earlier': {'SkipIfContained': ['True'], 'Approvers': ['a-approver', 'b-approver', ' ']}}
        result, _ssm = self._skip([self._run('exec-earlier', 0), self._run(self.OWN_ID, 5)], event=event, inputs=inputs)
        assert result == {'Skip': True}

    def test_holds_back_on_any_earlier_run_on_the_same_terms(self):
        runs = [self._run('exec-manual', 0), self._run('exec-rule', 1), self._run(self.OWN_ID, 5)]
        result, _ssm = self._skip(runs, inputs={'exec-manual': {'Approvers': ['arn:aws:iam::123456789012:role/Other']}})
        assert result == {'Skip': True}

    def test_ignores_runs_of_documents_that_only_share_the_prefix(self):
        runs = [self._run('exec-other', 0, document=f'{self.DOCUMENT}-2'), self._run(self.OWN_ID, 5)]
        result, ssm = self._skip(runs)
        assert result == {'Skip': False}
        ssm.get_automation_execution.assert_not_called()

    def test_ignores_an_earlier_listed_run_with_no_start_time(self):
        # It has not reached its own check yet. Once it starts, this run is the earlier one for it, so it is the
        # one that skips; counting it as earlier here could leave both runs skipping because of each other.
        result, ssm = self._skip([self._run('exec-pending', None), self._run(self.OWN_ID, 5)])
        assert result == {'Skip': False}
        ssm.get_automation_execution.assert_not_called()

    def test_goes_on_when_its_own_run_has_no_start_time(self):
        # Without its own start time it cannot tell which runs are earlier; containing is the safe direction.
        result, ssm = self._skip([self._run('exec-earlier', 0), self._run(self.OWN_ID, None)])
        assert result == {'Skip': False}
        ssm.get_automation_execution.assert_not_called()

    def test_goes_on_when_it_cannot_find_its_own_run(self):
        # Skipping here could leave every run skipping because of the others; containing is the safe direction.
        result, _ssm = self._skip([self._run('exec-earlier', 0)])
        assert result == {'Skip': False}

    def test_does_not_list_runs_once_contained(self):
        _iam, ssm, client = self._clients([], attached=[self.POLICY_ARN])
        with patch('check_contained.boto3.client', side_effect=client):
            assert check_contained.handler(self._event(), None) == {'Skip': True}
        ssm.get_paginator.assert_not_called()

    def test_does_not_list_runs_without_the_input(self):
        # The check after approval leaves it off, so an approved run is never held back by one still waiting.
        result, ssm = self._skip(
            [self._run('exec-earlier', 0), self._run(self.OWN_ID, 5)], event=self._event(dedupe=False)
        )
        assert result == {'Skip': False}
        ssm.get_paginator.assert_not_called()

    def test_retries_throttling_with_the_standard_retry_mode(self):
        _iam, _ssm, client = self._clients([self._run(self.OWN_ID, 0)])
        with patch('check_contained.boto3.client', side_effect=client) as boto_client:
            check_contained.handler(self._event(), None)
        ssm_call = next(call for call in boto_client.call_args_list if call.args[0] == 'ssm')
        assert ssm_call.kwargs['config'].retries == {'mode': 'standard', 'max_attempts': 5}

    def test_propagates_a_throttling_failure(self):
        # The runbook sends a failed check on to approval, so the error must surface, not read as "skip".
        _iam, ssm, client = self._clients([])
        ssm.get_paginator.return_value.paginate.side_effect = _client_error('ThrottlingException')
        with patch('check_contained.boto3.client', side_effect=client):
            with pytest.raises(ClientError):
                check_contained.handler(self._event(), None)

    def test_propagates_a_failure_to_read_an_earlier_run(self):
        _iam, ssm, client = self._clients([self._run('exec-earlier', 0), self._run(self.OWN_ID, 5)])
        ssm.get_automation_execution.side_effect = _client_error('ThrottlingException')
        with patch('check_contained.boto3.client', side_effect=client):
            with pytest.raises(ClientError):
                check_contained.handler(self._event(), None)


class TestRecordContainment:
    def test_tags_role_with_utc_containment_time(self):
        iam = MagicMock()
        with patch('record_containment.boto3.client', return_value=iam) as client:
            result = record_containment.handler({'RoleName': ROLE_NAME, 'TagKey': TAG_KEY}, None)

        client.assert_called_once_with('iam')
        contained_at = result['ContainedAt']
        iam.tag_role.assert_called_once_with(RoleName=ROLE_NAME, Tags=[{'Key': TAG_KEY, 'Value': contained_at}])
        parsed = datetime.strptime(contained_at, record_containment.TIMESTAMP_FORMAT).replace(tzinfo=timezone.utc)
        assert abs(datetime.now(timezone.utc) - parsed) < timedelta(minutes=1)

    def test_timestamp_format_matches_release_gate(self):
        # The release gate parses the tag this step writes; the formats must agree.
        assert record_containment.TIMESTAMP_FORMAT == release_gate.TIMESTAMP_FORMAT


class TestStopSessions:
    # Not 'DEFAULT', which is also the API's default, so a script ignoring the input would fail.
    QUALIFIER = 'support_endpoint'

    def _event(self, session_ids):
        return {'SessionIds': session_ids, 'RuntimeArn': RUNTIME_ARN, 'Qualifier': self.QUALIFIER}

    def test_no_sessions_makes_no_calls(self):
        with patch('stop_sessions.boto3.client') as client:
            assert stop_sessions.handler(self._event([]), None) == {'Stopped': []}
        client.assert_not_called()

    def test_blank_session_ids_are_ignored(self):
        with patch('stop_sessions.boto3.client') as client:
            assert stop_sessions.handler(self._event(['', ' ']), None) == {'Stopped': []}
        client.assert_not_called()

    def test_stops_each_session_with_runtime_and_qualifier(self):
        agentcore = MagicMock()
        with patch('stop_sessions.boto3.client', return_value=agentcore) as client:
            result = stop_sessions.handler(self._event([' session-1', 'session-2']), None)

        client.assert_called_once_with('bedrock-agentcore')
        assert result == {'Stopped': ['session-1', 'session-2']}
        agentcore.stop_runtime_session.assert_any_call(
            agentRuntimeArn=RUNTIME_ARN, runtimeSessionId='session-1', qualifier=self.QUALIFIER
        )
        agentcore.stop_runtime_session.assert_any_call(
            agentRuntimeArn=RUNTIME_ARN, runtimeSessionId='session-2', qualifier=self.QUALIFIER
        )

    def test_attempts_every_session_and_names_the_failures(self):
        agentcore = MagicMock()
        agentcore.stop_runtime_session.side_effect = [_client_error('AccessDeniedException'), None]
        with patch('stop_sessions.boto3.client', return_value=agentcore):
            with pytest.raises(RuntimeError) as excinfo:
                stop_sessions.handler(self._event(['session-1', 'session-2']), None)

        assert agentcore.stop_runtime_session.call_count == 2
        message = str(excinfo.value)
        assert 'containment policy is attached' in message
        assert 'Stopped 1 of 2' in message
        assert 'session-1 (AccessDeniedException)' in message
        assert 'session-2' not in message.split('not stopped:')[1]

    def test_connection_failure_is_reported_per_session(self):
        agentcore = MagicMock()
        agentcore.stop_runtime_session.side_effect = EndpointConnectionError(endpoint_url='https://example')
        with patch('stop_sessions.boto3.client', return_value=agentcore):
            with pytest.raises(RuntimeError) as excinfo:
                stop_sessions.handler(self._event(['session-1']), None)

        assert 'session-1 (EndpointConnectionError)' in str(excinfo.value)

    def test_sdk_without_stop_runtime_session_reports_every_session_not_stopped(self):
        agentcore = MagicMock(spec=[])
        with patch('stop_sessions.boto3.client', return_value=agentcore):
            with pytest.raises(RuntimeError) as excinfo:
                stop_sessions.handler(self._event(['session-1', 'session-2']), None)

        message = str(excinfo.value)
        assert 'Stopped 0 of 2' in message
        assert 'session-1 (StopRuntimeSession unsupported by SDK)' in message
        assert 'session-2 (StopRuntimeSession unsupported by SDK)' in message

    def test_sdk_without_agentcore_reports_every_session_not_stopped(self):
        error = UnknownServiceError(service_name='bedrock-agentcore', known_service_names='iam')
        with patch('stop_sessions.boto3.client', side_effect=error):
            with pytest.raises(RuntimeError) as excinfo:
                stop_sessions.handler(self._event(['session-1']), None)

        assert 'Stopped 0 of 1' in str(excinfo.value)
        assert 'session-1 (UnknownServiceError)' in str(excinfo.value)


class TestReleaseGate:
    def _event(self, force=False, max_lifetime_seconds='28800'):
        return {
            'RoleName': ROLE_NAME,
            'TagKey': TAG_KEY,
            'MaxLifetimeSeconds': max_lifetime_seconds,
            'Force': force,
        }

    def _run(self, role, force=False, max_lifetime_seconds='28800'):
        iam = MagicMock()
        iam.get_role.return_value = {'Role': role}
        with patch('release_gate.boto3.client', return_value=iam):
            return release_gate.handler(self._event(force, max_lifetime_seconds), None), iam

    def test_refuses_before_gate_and_names_the_opening_time(self):
        contained_at = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(hours=1)
        role = _role([{'Key': TAG_KEY, 'Value': _fmt(contained_at)}])

        with pytest.raises(RuntimeError) as excinfo:
            self._run(role)

        expected_open = contained_at + timedelta(seconds=28800 + 3600)
        assert f'It opens at {_fmt(expected_open)}' in str(excinfo.value)

    def test_passes_after_gate(self):
        contained_at = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(hours=10)
        role = _role([{'Key': TAG_KEY, 'Value': _fmt(contained_at)}])

        result, iam = self._run(role)

        iam.get_role.assert_called_once_with(RoleName=ROLE_NAME)
        assert result['GateStatus'] == 'passed'
        assert result['GateOpenedAt'] == _fmt(contained_at + timedelta(hours=9))

    def test_gate_includes_role_max_session_duration(self):
        contained_at = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(hours=10)
        role = _role([{'Key': TAG_KEY, 'Value': _fmt(contained_at)}], max_session_duration=4 * 3600)

        with pytest.raises(RuntimeError) as excinfo:
            self._run(role)

        assert f'It opens at {_fmt(contained_at + timedelta(hours=12))}' in str(excinfo.value)

    def test_gate_uses_the_runtime_max_lifetime_passed_in(self):
        # Not AgentCore's 28800-second default, so a script ignoring the input would fail.
        contained_at = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(minutes=30)
        role = _role([{'Key': TAG_KEY, 'Value': _fmt(contained_at)}])

        with pytest.raises(RuntimeError) as excinfo:
            self._run(role, max_lifetime_seconds=600)

        assert f'It opens at {_fmt(contained_at + timedelta(seconds=600 + 3600))}' in str(excinfo.value)

    def test_refuses_when_tag_missing(self):
        with pytest.raises(RuntimeError) as excinfo:
            self._run(_role([{'Key': 'other', 'Value': 'x'}]))
        assert f'has no {TAG_KEY} tag' in str(excinfo.value)
        assert 'Force=true' in str(excinfo.value)

    def test_refuses_when_role_has_no_tags(self):
        with pytest.raises(RuntimeError) as excinfo:
            self._run(_role())
        assert f'has no {TAG_KEY} tag' in str(excinfo.value)

    def test_refuses_when_tag_unparseable(self):
        with pytest.raises(RuntimeError) as excinfo:
            self._run(_role([{'Key': TAG_KEY, 'Value': 'not-a-time'}]))
        assert 'is not a' in str(excinfo.value)

    @pytest.mark.parametrize('force', [True, 'true', 'True'])
    def test_force_skips_gate_without_reading_role(self, force):
        result, iam = self._run(_role(), force=force)
        assert result == {'GateStatus': 'forced'}
        iam.get_role.assert_not_called()

    @pytest.mark.parametrize('force', [False, 'false', None])
    def test_force_false_values_still_check_gate(self, force):
        with pytest.raises(RuntimeError):
            self._run(_role(), force=force)
