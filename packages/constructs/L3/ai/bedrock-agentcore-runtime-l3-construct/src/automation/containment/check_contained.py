"""
`contain` runbook step: reports whether this run should change nothing.

With SkipIfContained, a run on a role that already carries the containment
policy skips approval, the attach and the containment tag, so repeated
automatic triggers neither queue approvals nor move the release gate forward.
Without it, the step makes no AWS call and the run proceeds as before.

With SkipIfEarlierRunActive as well, a run that will wait for approval also
skips while an earlier run on the same terms is still pending, in progress or
waiting: a run of the same document with SkipIfContained and the same
Approvers and MinRequiredApprovals, as every run the auto-contain rule starts
has. Until the first run is approved the policy is not attached, so without
this every denied call would queue another run waiting for approval. Other
runs never cause a skip: a run with no approvers attaches within seconds, so
there is no queue to protect, and a run started by hand on other terms may
never be approved. Only an earlier run counts, by start time and then
execution ID, so of several runs started together exactly one goes on. When
the run cannot find itself in the list, it does not skip: going on to contain
is the safe direction.
"""

import boto3
from botocore.config import Config

ACTIVE_STATUSES = ["Pending", "InProgress", "Waiting"]

# The runbook's MinRequiredApprovals default, for a run that did not supply it.
DEFAULT_MIN_REQUIRED_APPROVALS = 1

# DescribeAutomationExecutions allows 3 requests per second per account; retry throttling before failing.
_RETRY_CONFIG = Config(retries={"mode": "standard", "max_attempts": 5})


def handler(events: dict, _context: object) -> dict:
    if not _is_true(events.get("SkipIfContained")):
        return {"Skip": False}
    if _is_contained(events["RoleName"], events["PolicyArn"]):
        return {"Skip": True}
    terms = _terms(events.get("Approvers"), events.get("MinRequiredApprovals"))
    approvers, _min_required = terms
    if _is_true(events.get("SkipIfEarlierRunActive")) and approvers:
        return {"Skip": _earlier_run_on_same_terms(events["DocumentName"], events["ExecutionId"], terms)}
    return {"Skip": False}


def _is_contained(role_name: str, policy_arn: str) -> bool:
    pages = boto3.client("iam").get_paginator("list_attached_role_policies").paginate(RoleName=role_name)
    return any(policy["PolicyArn"] == policy_arn for page in pages for policy in page.get("AttachedPolicies", []))


def _earlier_run_on_same_terms(document_name: str, execution_id: str, terms: tuple) -> bool:
    ssm = boto3.client("ssm", config=_RETRY_CONFIG)
    pages = ssm.get_paginator("describe_automation_executions").paginate(
        Filters=[
            # A prefix filter, so other documents sharing the prefix are dropped below.
            {"Key": "DocumentNamePrefix", "Values": [document_name]},
            {"Key": "ExecutionStatus", "Values": ACTIVE_STATUSES},
        ]
    )
    runs = [
        run
        for page in pages
        for run in page.get("AutomationExecutionMetadataList", [])
        if run.get("DocumentName") == document_name
    ]
    own = next((run for run in runs if run["AutomationExecutionId"] == execution_id), None)
    if own is None or "ExecutionStartTime" not in own:
        return False
    # A run with no start time has not reached this check yet. Once it starts, its start time is later than
    # this run's, so this run is the earlier one for it too. Counting it as earlier here instead could leave
    # both runs skipping because of each other.
    earlier = (
        run
        for run in runs
        if run["AutomationExecutionId"] != execution_id and "ExecutionStartTime" in run and _order(run) < _order(own)
    )
    return any(_run_terms(ssm, run["AutomationExecutionId"]) == terms for run in earlier)


def _order(run: dict) -> tuple:
    return (run["ExecutionStartTime"], run["AutomationExecutionId"])


def _run_terms(ssm: object, execution_id: str) -> tuple | None:
    """The terms another run contains on, or None when it would not skip itself (started without SkipIfContained)."""
    execution = ssm.get_automation_execution(AutomationExecutionId=execution_id)["AutomationExecution"]
    # Parameters holds only the values supplied at start; a missing one takes the runbook default.
    parameters = execution.get("Parameters", {})
    if not _is_true(_first(parameters, "SkipIfContained")):
        return None
    return _terms(parameters.get("Approvers"), _first(parameters, "MinRequiredApprovals"))


def _terms(approvers: object, min_required: object) -> tuple:
    named = sorted(a.strip() for a in approvers or [] if isinstance(a, str) and a.strip())
    required = DEFAULT_MIN_REQUIRED_APPROVALS if min_required in (None, "") else int(min_required)
    return (tuple(named), required)


def _first(parameters: dict, name: str) -> object:
    values = parameters.get(name)
    return values[0] if values else None


def _is_true(value: object) -> bool:
    return value is True or str(value).lower() == "true"
