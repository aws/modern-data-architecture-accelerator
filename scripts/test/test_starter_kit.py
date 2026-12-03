#!/usr/bin/env python3
"""
Starter Kit Test Runner — determines affected modules and runs targeted tests.

Run from the single @aws-mdaa/starter-kits package (starter_kits/). Iterates
every kit (each subdirectory of starter_kits/ with an mdaa.yaml) and, for each,
determines which tests need to run based on what changed:

  1. mdaa.yaml changed → CLI baseline test runs
  2. mdaa.yaml context values changed → module synth tests run for modules
     whose config files reference the changed context keys
  3. Module config file changed → that module's synth test runs
  4. Upstream module code changed (via nx affected) → synth tests for modules
     using that package run
  5. @aws-mdaa/cli changed (via nx affected) → CLI baseline test runs
  6. NX_RUN_ALL=true or UPDATE_BASELINES=true → run all tests for all kits

Each kit's diff test file lives at starter_kits/test/<kit>/<kit>.diff.test.ts.
Jest is invoked per affected kit, scoped to that kit's test file path (test
names like "shared/roles synth baseline" are not unique across kits, so a name
pattern alone is insufficient — the file path disambiguates).

Usage (from the starter_kits/ package directory):
  python3 ../scripts/test/test_starter_kit.py              # all kits
  python3 ../scripts/test/test_starter_kit.py --kit smus_data_mesh  # one kit
  python3 ../scripts/test/test_starter_kit.py --list-kits  # print kit names, one per line
  python3 ../scripts/test/test_starter_kit.py --kit lakehouse_analytics --shard 2/3

The --kit selector lets CI run one job per kit (e.g. a dynamically generated
child pipeline); --list-kits is what the generator uses to enumerate them.
--shard INDEX/TOTAL (1-based, as GitLab's CI_NODE_INDEX/CI_NODE_TOTAL) runs
only that slice of the kit's selected tests, so one kit can span parallel jobs.

Environment:
  NX_RUN_ALL        - If "true", run all tests regardless of affected detection
  UPDATE_BASELINES  - If "true", passed through to Jest for baseline updates
  CI_MERGE_REQUEST_TARGET_BRANCH_NAME - Target branch for affected detection (CI)
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path


def get_repo_root() -> Path:
    """Get the repository root directory."""
    result = subprocess.run(
        ["git", "rev-parse", "--show-toplevel"],
        capture_output=True, text=True, check=True,
    )
    return Path(result.stdout.strip())


def get_nx_base() -> str:
    """Compute the nx affected base ref (merge-base with target branch)."""
    target = os.environ.get("CI_MERGE_REQUEST_TARGET_BRANCH_NAME")
    target_ref = f"origin/{target}" if target else "origin/main"
    result = subprocess.run(
        ["git", "merge-base", target_ref, "HEAD"],
        capture_output=True, text=True, check=True,
    )
    return result.stdout.strip()


def get_target_ref() -> str:
    """Git ref to compare against for file-level diff detection."""
    target = os.environ.get("CI_MERGE_REQUEST_TARGET_BRANCH_NAME")
    return f"origin/{target}" if target else "origin/main"


def get_changed_files() -> list[str] | None:
    """Get files changed between target ref and HEAD, or None if git failed."""
    try:
        nx_base = get_nx_base()
        result = subprocess.run(
            ["git", "diff", "--name-only", nx_base],
            capture_output=True, text=True, check=True,
        )
        return [f.strip() for f in result.stdout.strip().split("\n") if f.strip()]
    except subprocess.CalledProcessError:
        return None


def get_file_diff(file_path: str) -> str:
    """Get the unified diff for a specific file."""
    try:
        nx_base = get_nx_base()
        result = subprocess.run(
            ["git", "diff", nx_base, "--", file_path],
            capture_output=True, text=True, check=True,
        )
        return result.stdout
    except subprocess.CalledProcessError:
        return ""


def parse_nx_projects(stdout: str) -> set[str]:
    """Extract @aws-mdaa package names from `nx show projects` output.

    nx emits a single-line JSON array (`["@aws-mdaa/cli",...]`), so parse JSON
    first. Falls back to one-name-per-line for other output formats.
    """
    out = stdout.strip()
    if not out:
        return set()
    try:
        parsed = json.loads(out)
    except json.JSONDecodeError:
        pass
    else:
        if isinstance(parsed, list):
            return {p for p in parsed if isinstance(p, str) and p.startswith("@aws-mdaa/")}
    return {line.strip() for line in out.split("\n") if line.strip().startswith("@aws-mdaa/")}


def get_nx_affected_packages(repo_root: Path) -> set[str] | None:
    """Get the full list of affected @aws-mdaa packages from nx, or None if nx failed.

    This includes transitive dependents — nx already computes the full graph.
    """
    nx_base = get_nx_base()
    nx_head = "HEAD" if os.environ.get("CI") == "true" else ""

    cmd = ["npx", "nx", "show", "projects", "--affected", f"--base={nx_base}"]
    if nx_head:
        cmd.append(f"--head={nx_head}")

    try:
        result = subprocess.run(
            cmd,
            capture_output=True, text=True, timeout=60,
            cwd=str(repo_root),
        )
        if result.returncode == 0:
            return parse_nx_projects(result.stdout)
        print(f"WARNING: nx show projects --affected exited with code {result.returncode}", file=sys.stderr)
        if result.stderr.strip():
            print(f"  stderr: {result.stderr.strip()[:200]}", file=sys.stderr)
    except subprocess.TimeoutExpired:
        print("WARNING: nx show projects --affected timed out after 60s", file=sys.stderr)

    return None


def parse_mdaa_yaml(kit_dir: Path) -> dict:
    """Parse the kit's mdaa.yaml and return the full config dict."""
    mdaa_yaml = kit_dir / "mdaa.yaml"
    if not mdaa_yaml.is_file():
        return {}

    try:
        import yaml
        with open(mdaa_yaml) as f:
            return yaml.safe_load(f) or {}
    except ImportError:
        print("WARNING: PyYAML not available. Cannot parse mdaa.yaml for module-level filtering.", file=sys.stderr)
        print("WARNING: Falling back to running all tests.", file=sys.stderr)
        return {}


def get_kit_modules(config: dict) -> list[dict]:
    """Extract the list of modules with their domain/module names and config paths.

    Returns a list of dicts:
    [{"domain": "govern", "module": "roles", "module_path": "@aws-mdaa/roles",
      "config_files": ["./govern/roles.yaml"]}, ...]
    """
    if not config:
        return []

    modules = []
    domains = config.get("domains", {})
    env_templates = config.get("env_templates", {})

    for domain_name, domain_config in domains.items():
        if not isinstance(domain_config, dict):
            continue
        environments = domain_config.get("environments", {})
        for _env_name, env_config in environments.items():
            if not isinstance(env_config, dict):
                continue

            # Direct modules
            env_modules = env_config.get("modules", {})
            for mod_name, mod_config in (env_modules or {}).items():
                if not isinstance(mod_config, dict):
                    continue
                module_path = mod_config.get("module_path", "")
                config_files = mod_config.get("module_configs", [])
                if module_path:
                    modules.append({
                        "domain": domain_name,
                        "module": mod_name,
                        "module_path": module_path,
                        "config_files": config_files or [],
                    })

            # Template-based modules
            template_name = env_config.get("template")
            if template_name and template_name in env_templates:
                template_modules = env_templates[template_name].get("modules", {})
                for mod_name, mod_config in (template_modules or {}).items():
                    if not isinstance(mod_config, dict):
                        continue
                    module_path = mod_config.get("module_path", "")
                    config_files = mod_config.get("module_configs", [])
                    if module_path:
                        modules.append({
                            "domain": domain_name,
                            "module": mod_name,
                            "module_path": module_path,
                            "config_files": config_files or [],
                        })

    return modules


def find_context_keys_in_file(file_path: Path) -> set[str]:
    """Find all {{context:key}} references in a file."""
    if not file_path.is_file():
        return set()
    content = file_path.read_text()
    return set(re.findall(r"\{\{context:([\w-]+)\}\}", content))


def get_changed_context_keys(kit_dir: Path, repo_root: Path) -> set[str]:
    """Detect which context keys in mdaa.yaml have changed values.

    Parses the diff of mdaa.yaml to find context keys whose values changed.
    """
    kit_rel = str(kit_dir.relative_to(repo_root))
    mdaa_rel = f"{kit_rel}/mdaa.yaml"
    diff_output = get_file_diff(mdaa_rel)

    if not diff_output:
        return set()

    changed_keys: set[str] = set()
    in_context = False

    for line in diff_output.split("\n"):
        # Track whether we're in the context: section
        if re.match(r"^[+-]?\s*context:\s*$", line):
            in_context = True
            continue

        # Exit context section on unindented key (new top-level section)
        if in_context and not line.startswith(("+", "-", " ", "@")) and line.strip():
            in_context = False
            continue

        if not in_context:
            continue

        # Only look at added or removed lines (actual changes)
        if not line.startswith(("+", "-")) or line.startswith(("+++", "---")):
            continue

        # Extract the key from "  key: value" pattern (keys may contain hyphens)
        match = re.match(r"^[+-]\s+([\w-]+)\s*:", line)
        if match:
            changed_keys.add(match.group(1))

    return changed_keys


def modules_affected_by_context_changes(
    kit_modules: list[dict],
    changed_context_keys: set[str],
    kit_dir: Path,
) -> list[dict]:
    """Find modules whose config files reference any of the changed context keys."""
    affected = []
    for mod in kit_modules:
        for config_path in mod["config_files"]:
            full_path = (kit_dir / config_path).resolve()
            referenced_keys = find_context_keys_in_file(full_path)
            if referenced_keys & changed_context_keys:
                affected.append(mod)
                break
    return affected


def modules_affected_by_config_changes(
    kit_modules: list[dict],
    changed_files: list[str],
    kit_dir: Path,
    repo_root: Path,
) -> list[dict]:
    """Find modules whose config files have been directly modified."""
    kit_rel = str(kit_dir.relative_to(repo_root))
    affected = []

    for mod in kit_modules:
        for config_path in mod["config_files"]:
            # Normalize config path relative to repo root
            normalized = os.path.normpath(os.path.join(kit_rel, config_path))
            if normalized in changed_files:
                affected.append(mod)
                break

    return affected


def mdaa_yaml_changed(kit_dir: Path, changed_files: list[str], repo_root: Path) -> bool:
    """Check if the kit's mdaa.yaml has changed."""
    kit_rel = str(kit_dir.relative_to(repo_root))
    return f"{kit_rel}/mdaa.yaml" in changed_files


def get_tested_modules(test_file: Path) -> set[tuple[str, str]]:
    """Extract (domain, module) pairs that have a baselineModuleSynth test.

    Scans the kit's diff test file for baselineModuleSynth('kit', 'domain',
    'module', ...) calls. These are the modules that actually have a synth
    baseline test registered. A module declared in mdaa.yaml but missing here
    would match no Jest test, so --testNamePattern + --passWithNoTests would
    silently pass it green — see find_untested_targets().
    """
    tested: set[tuple[str, str]] = set()
    if not test_file.is_file():
        return tested

    # baselineModuleSynth('kit_name', 'domain', 'module', ...)
    call_re = re.compile(
        r"baselineModuleSynth\(\s*['\"][^'\"]+['\"]\s*,\s*"
        r"['\"]([^'\"]+)['\"]\s*,\s*['\"]([^'\"]+)['\"]"
    )
    content = test_file.read_text()
    for match in call_re.finditer(content):
        tested.add((match.group(1), match.group(2)))
    return tested


def find_untested_targets(
    affected_module_set: set[tuple[str, str]],
    tested_modules: set[tuple[str, str]],
) -> list[tuple[str, str]]:
    """Return targeted (domain, module) pairs that have no registered synth test.

    An empty tested_modules set means the test file could not be read or parsed;
    in that case we do not flag anything (avoid false positives) and let Jest run.
    """
    if not tested_modules:
        return []
    return sorted(affected_module_set - tested_modules)


def discover_kits(kits_root: Path) -> list[str]:
    """List kit names (subdirectories of starter_kits/ that contain an mdaa.yaml).

    Excludes the centralized 'test' directory and any non-kit entries.
    """
    kits = []
    for entry in sorted(kits_root.iterdir()):
        if not entry.is_dir() or entry.name == "test":
            continue
        if (entry / "mdaa.yaml").is_file():
            kits.append(entry.name)
    return kits


def kit_test_file(kits_root: Path, kit: str) -> Path:
    """Path to a kit's diff test file under the centralized test directory."""
    return kits_root / "test" / kit / f"{kit}.diff.test.ts"


# The package whose code assembles the shell commands the CLI baseline records.
# Matched against the nx affected set, so transitive changes (e.g. a config
# utility the CLI depends on) select the baseline too.
CLI_PACKAGE = "@aws-mdaa/cli"

# Jest test titles registered by @aws-mdaa/testing's baselineCliCommands and
# baselineModuleSynth; jest_name_pattern() must select exactly these.
CLI_BASELINE_TEST = "CLI command baseline"


@dataclass(frozen=True)
class KitTests:
    """The Jest tests selected for one kit, and the modules its generic driver registers."""

    kit: str
    names: list[str]
    modules: list[dict]


@dataclass(frozen=True)
class RunAllOptions:
    """Why every test of the kits runs, and which shard of them this job takes."""

    reason: str
    shard: tuple[int, int] | None = None


def module_test_name(domain: str, module: str) -> str:
    """Jest title of a module's synth baseline test."""
    return f"{domain}/{module} synth baseline"


def kit_test_names(affected_module_set: set[tuple[str, str]], *, include_cli_baseline: bool) -> list[str]:
    """Titles of the tests selected for a kit, CLI baseline first, then modules in sorted order."""
    names = [CLI_BASELINE_TEST] if include_cli_baseline else []
    names.extend(module_test_name(domain, module) for domain, module in sorted(affected_module_set))
    return names


def parse_shard(value: str) -> tuple[int, int]:
    """argparse type for --shard INDEX/TOTAL, 1-based like GitLab's CI_NODE_INDEX/CI_NODE_TOTAL."""
    match = re.fullmatch(r"(\d+)/(\d+)", value)
    if not match:
        raise argparse.ArgumentTypeError(f"expected INDEX/TOTAL (e.g. 2/3), got {value!r}")
    index, total = int(match.group(1)), int(match.group(2))
    if not 1 <= index <= total:
        raise argparse.ArgumentTypeError(f"INDEX must be between 1 and TOTAL, got {value!r}")
    return index, total


def shard_test_names(names: list[str], shard: tuple[int, int] | None) -> list[str]:
    """This shard's round-robin slice of names; all of them when unsharded."""
    if shard is None:
        return list(names)
    index, total = shard
    return names[index - 1::total]


def jest_name_pattern(names: list[str]) -> str:
    """Jest --testNamePattern selecting exactly the given test titles.

    Jest matches it unanchored against "<kit> Starter Kit <title>"; anchoring on
    the space before the title and on the end stops one title selecting another
    that it prefixes or ends.
    """
    return " (?:" + "|".join(re.escape(name) for name in names) + ")$"


def expected_test_count(names: list[str], all_modules: list[dict]) -> int:
    """How many registered tests the selected titles should run.

    The driver registers one test per mdaa.yaml module entry, so a module
    declared twice runs twice.
    """
    selected = set(names)
    count = 1 if CLI_BASELINE_TEST in selected else 0
    count += sum(1 for m in all_modules if module_test_name(m["domain"], m["module"]) in selected)
    return count


def count_executed_tests(results_file: Path) -> int | None:
    """Tests Jest actually ran (passed + failed) according to its --json output, or None if unreadable."""
    try:
        results = json.loads(results_file.read_text())
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(results, dict):
        return None
    return int(results.get("numPassedTests", 0)) + int(results.get("numFailedTests", 0))


def compute_affected(
    kit_dir: Path,
    repo_root: Path,
    changed_files: list[str],
    kit_modules: list[dict],
    affected_packages: set[str],
) -> tuple[bool, set[tuple[str, str]]]:
    """Determine the CLI-baseline flag and affected (domain, module) set.

    Combines the three detection paths: mdaa.yaml/context changes, module config
    file changes, and upstream code changes (nx affected). The affected package
    set is computed once by the caller and passed in (reused across all kits).
    """
    run_cli_baseline = False
    affected_module_set: set[tuple[str, str]] = set()

    # 1. mdaa.yaml changed -> CLI baseline must run; context changes affect modules
    if mdaa_yaml_changed(kit_dir, changed_files, repo_root):
        run_cli_baseline = True
        print(f"[{kit_dir.name}] mdaa.yaml changed: CLI baseline test will run")

        changed_keys = get_changed_context_keys(kit_dir, repo_root)
        if changed_keys:
            print(f"  Context keys changed: {', '.join(sorted(changed_keys))}")
            for m in modules_affected_by_context_changes(kit_modules, changed_keys, kit_dir):
                affected_module_set.add((m["domain"], m["module"]))
                print(f"  -> {m['domain']}/{m['module']} (uses changed context)")

    # 2. Module config files changed -> those modules' synth tests run
    config_affected = modules_affected_by_config_changes(kit_modules, changed_files, kit_dir, repo_root)
    for m in config_affected:
        affected_module_set.add((m["domain"], m["module"]))
    if config_affected:
        names = [f"{m['domain']}/{m['module']}" for m in config_affected]
        print(f"[{kit_dir.name}] module config changes: {', '.join(names)}")

    # 3. Upstream code changes (nx affected handles transitive deps)
    if affected_packages:
        code_affected = [m for m in kit_modules if m["module_path"] in affected_packages]
        for m in code_affected:
            affected_module_set.add((m["domain"], m["module"]))
        if code_affected:
            names = [f"{m['domain']}/{m['module']}" for m in code_affected]
            print(f"[{kit_dir.name}] upstream code changes (nx affected): {', '.join(names)}")

    # 5. CLI change -> command assembly changed -> CLI baseline must run.
    # CLI_PACKAGE is never a kit module_path, so path 3 cannot select it, and a
    # CLI-only change touches no kit mdaa.yaml, so path 1 cannot either. Without
    # this the module synth baselines still run and pass (template output is
    # unaffected by command-string changes) while the CLI baseline goes stale.
    if CLI_PACKAGE in affected_packages:
        run_cli_baseline = True
        print(f"[{kit_dir.name}] {CLI_PACKAGE} affected: CLI baseline test will run")

    return run_cli_baseline, affected_module_set


def report_untested_targets(
    kit: str, test_file: Path, affected_module_set: set[tuple[str, str]]
) -> list[tuple[str, str]]:
    """Return targeted modules in a kit that have no baselineModuleSynth test.

    Such a module would match zero Jest tests, and --passWithNoTests would let
    its changed synth pass with a green build. The caller fails the run loudly.
    """
    untested = find_untested_targets(affected_module_set, get_tested_modules(test_file))
    if untested:
        names = ", ".join(f"{kit}:{d}/{m}" for d, m in untested)
        print(
            f"ERROR: changed module(s) in kit '{kit}' have no synth baseline test: {names}",
            file=sys.stderr,
        )
    return untested


def run_jest_for_kit(tests: KitTests) -> int:
    """Run the given tests of a single kit using the generic test driver.

    Sets STARTER_KIT_NAME and STARTER_KIT_MODULES env vars so the generic
    starter-kit.diff.test.ts can register tests dynamically. jest
    --testNamePattern selects only the named tests to actually run.
    """
    kit = tests.kit
    test_pattern = jest_name_pattern(tests.names)

    # The generic test file; all kits share it (per-kit state via env vars).
    generic_test = "test/starter-kit.diff.test.ts"

    # Module list for the generic test driver to register tests from.
    modules_json = json.dumps(
        [{"domain": m["domain"], "module": m["module"]} for m in tests.modules]
    )

    print(f"\n{'-' * 70}")
    print(f"[{kit}] running {len(tests.names)} test(s): {', '.join(tests.names)}")
    print(f"[{kit}] modules registered: {len(tests.modules)}")

    env = {
        **os.environ,
        "STARTER_KIT_NAME": kit,
        "STARTER_KIT_MODULES": modules_json,
    }
    with tempfile.TemporaryDirectory() as tmp:
        results_file = Path(tmp) / "jest-results.json"
        jest_cmd = [
            "npx", "jest", "--passWithNoTests", "--coverage",
            "--testPathPattern", generic_test.replace(".", "\\."),
            "--testNamePattern", test_pattern,
            "--json", f"--outputFile={results_file}",
        ]
        print(f"[{kit}] $ {' '.join(jest_cmd)}")
        rc = subprocess.run(jest_cmd, env=env).returncode
        executed = count_executed_tests(results_file)

    # Jest exits 0 when the name pattern selects nothing, so check it ran what was selected.
    expected = expected_test_count(tests.names, tests.modules)
    if rc == 0 and executed != expected:
        print(
            f"ERROR: [{kit}] expected Jest to run {expected} test(s) but it ran "
            f"{'an unknown number' if executed is None else executed}",
            file=sys.stderr,
        )
        return 1
    return rc


def run_kit_shard(tests: KitTests, shard: tuple[int, int] | None) -> int:
    """Run this shard's slice of a kit's selected tests (all of them when unsharded)."""
    names = shard_test_names(tests.names, shard)
    label = f"shard {shard[0]}/{shard[1]}" if shard else "selection"
    if not names:
        print(f"[{tests.kit}] {label} has no tests to run -> skipping")
        return 0
    if shard is not None:
        print(f"[{tests.kit}] {label}: {len(names)} of {len(tests.names)} selected test(s)")
    return run_jest_for_kit(KitTests(tests.kit, names, tests.modules))


def all_kit_tests(kit: str, kits_root: Path) -> KitTests:
    """Every test the generic driver registers for a kit: the CLI baseline and each mdaa.yaml module."""
    config = parse_mdaa_yaml(kits_root / kit)
    modules = get_kit_modules(config) if config else []
    names = kit_test_names({(m["domain"], m["module"]) for m in modules}, include_cli_baseline=True)
    return KitTests(kit, names, modules)


def select_kit(
    kit: str,
    kits_root: Path,
    repo_root: Path,
    changed_files: list[str],
    affected_packages: set[str],
) -> tuple[Path, bool, set[tuple[str, str]], list[dict]] | None:
    """Compute the test selection for one kit, or None if nothing is affected.

    Returns (test_file, run_cli_baseline, affected_module_set, all_modules).
    """
    kit_dir = kits_root / kit
    config = parse_mdaa_yaml(kit_dir)
    if not config:
        # Cannot parse this kit's mdaa.yaml — run all its tests to be safe.
        print(f"[{kit}] could not parse mdaa.yaml -> running ALL of its tests")
        return kit_test_file(kits_root, kit), True, set(), []

    kit_modules = get_kit_modules(config)
    print(f"[{kit}] {len(kit_modules)} module(s) declared in mdaa.yaml")
    run_cli_baseline, affected_module_set = compute_affected(
        kit_dir, repo_root, changed_files, kit_modules, affected_packages,
    )
    if not run_cli_baseline and not affected_module_set:
        print(f"[{kit}] no changes affect this kit -> skipping")
        return None
    return kit_test_file(kits_root, kit), run_cli_baseline, affected_module_set, kit_modules


def _run_all_kits(kits: list[str], kits_root: Path, options: RunAllOptions) -> int:
    """Run every registered test of each kit, or this shard's share of them, sequentially."""
    print(f"\n{'=' * 70}")
    print(f"Running ALL starter kit tests ({options.reason})")
    print(f"{'=' * 70}")

    exit_code = 0
    for kit in kits:
        rc = run_kit_shard(all_kit_tests(kit, kits_root), options.shard)
        if rc != 0:
            exit_code = rc
    return exit_code


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """Parse CLI arguments for the starter kit test runner."""
    parser = argparse.ArgumentParser(description="Starter kit diff test runner.")
    parser.add_argument(
        "--kit",
        help="Restrict the run to a single kit (directory name under starter_kits/). "
        "Used by per-kit CI jobs.",
    )
    parser.add_argument(
        "--list-kits",
        action="store_true",
        help="Print discovered kit names (one per line) and exit. Used by the CI "
        "child-pipeline generator.",
    )
    parser.add_argument(
        "--shard",
        type=parse_shard,
        metavar="INDEX/TOTAL",
        help="Run only this 1-based shard of the kit's selected tests, e.g. "
        '"$CI_NODE_INDEX/$CI_NODE_TOTAL" in a GitLab parallel job. Requires --kit.',
    )
    args = parser.parse_args(argv)
    if args.shard and not args.kit:
        parser.error("--shard requires --kit")
    return args


@dataclass(frozen=True)
class RunContext:
    """What one runner invocation works on, resolved from its arguments and environment."""

    kits_root: Path
    repo_root: Path
    kits: list[str]
    kit_filter: str | None
    shard: tuple[int, int] | None
    run_all: bool
    update_baselines: bool


def resolve_context(args: argparse.Namespace, kits_root: Path) -> RunContext:
    """Discover the kits, apply --kit, and read NX_RUN_ALL and UPDATE_BASELINES."""
    repo_root = get_repo_root()
    update_baselines = os.environ.get("UPDATE_BASELINES", "false").lower() == "true"
    if update_baselines:
        os.environ["UPDATE_BASELINES"] = "true"

    kits = discover_kits(kits_root)
    if args.kit:
        if args.kit not in kits:
            print(
                f"ERROR: --kit '{args.kit}' is not a discovered kit. "
                f"Available: {', '.join(kits) if kits else 'none'}",
                file=sys.stderr,
            )
            sys.exit(1)
        kits = [args.kit]

    return RunContext(
        kits_root=kits_root,
        repo_root=repo_root,
        kits=kits,
        kit_filter=args.kit,
        shard=args.shard,
        run_all=os.environ.get("NX_RUN_ALL", "false").lower() == "true",
        update_baselines=update_baselines,
    )


def print_header(ctx: RunContext) -> None:
    """Print the run's settings."""
    print(f"{'=' * 70}")
    print("Starter Kit Test Runner")
    print(f"{'=' * 70}")
    print(f"  Working dir      : {ctx.kits_root}")
    print(f"  Repo root        : {ctx.repo_root}")
    print(f"  Kit filter       : {ctx.kit_filter or '(all)'}")
    print(f"  Shard            : {f'{ctx.shard[0]}/{ctx.shard[1]}' if ctx.shard else '(none)'}")
    print(f"  Kits to consider : {len(ctx.kits)} ({', '.join(ctx.kits) if ctx.kits else 'none'})")
    print(f"  NX_RUN_ALL       : {ctx.run_all}")
    print(f"  UPDATE_BASELINES : {ctx.update_baselines}")
    print(f"  Target ref       : {get_target_ref()}")


def fail_if_sharded(shard: tuple[int, int] | None, what: str) -> None:
    """Exit on a detection failure in a sharded run, which needs the same selection as its sibling shards."""
    if shard:
        print(f"ERROR: {what} failed; a sharded run needs it to agree with the other shards.", file=sys.stderr)
        sys.exit(1)


def changed_files_or_exit(shard: tuple[int, int] | None) -> list[str]:
    """Files changed since the merge-base; an unsharded run treats a git failure as no changes."""
    changed_files = get_changed_files()
    if changed_files is None:
        fail_if_sharded(shard, "git diff against the merge-base")
        changed_files = []
    print(f"\nChanged files vs {get_nx_base()[:12]} (merge-base): {len(changed_files)}")
    for f in changed_files[:40]:
        print(f"    {f}")
    if len(changed_files) > 40:
        print(f"    ... and {len(changed_files) - 40} more")
    return changed_files


def affected_packages_or_exit(repo_root: Path, shard: tuple[int, int] | None) -> set[str]:
    """nx affected packages; an unsharded run treats an nx failure as none affected."""
    affected_packages = get_nx_affected_packages(repo_root)
    if affected_packages is None:
        fail_if_sharded(shard, "nx affected detection")
        affected_packages = set()
    print(f"\nnx affected @aws-mdaa packages: {len(affected_packages)}")
    for pkg in sorted(affected_packages):
        print(f"    {pkg}")
    return affected_packages


def select_kit_tests(ctx: RunContext, changed_files: list[str], affected_packages: set[str]) -> list[KitTests]:
    """The tests each affected kit must run; unaffected kits are left out."""
    print(f"\n{'-' * 70}")
    print("Per-kit affected analysis")
    print(f"{'-' * 70}")
    selections: list[KitTests] = []
    for kit in ctx.kits:
        selection = select_kit(kit, ctx.kits_root, ctx.repo_root, changed_files, affected_packages)
        if selection is None:
            continue
        _test_file, run_cli_baseline, affected_module_set, all_modules = selection
        names = kit_test_names(affected_module_set, include_cli_baseline=run_cli_baseline)
        selections.append(KitTests(kit, names, all_modules))
    return selections


def run_selections(ctx: RunContext, selections: list[KitTests]) -> int:
    """Run each selected kit's tests, or this shard's share of them, and return the worst exit code."""
    print(f"Summary: {len(selections)} of {len(ctx.kits)} kit(s) affected; running their tests:")
    for tests in selections:
        print(f"    {tests.kit}: {len(tests.names)} test(s) -> {', '.join(tests.names)}")
    print(f"{'-' * 70}")

    results = [(tests.kit, run_kit_shard(tests, ctx.shard)) for tests in selections]
    exit_code = next((rc for _kit, rc in results if rc != 0), 0)

    print(f"\n{'=' * 70}")
    print("Starter Kit Test Runner - results")
    print(f"{'=' * 70}")
    for kit, rc in results:
        print(f"    {'PASS' if rc == 0 else 'FAIL'}  {kit}")
    print(f"  Overall: {'PASS' if exit_code == 0 else 'FAIL'}")
    print(f"{'=' * 70}")
    return exit_code


def main():
    args = parse_args()
    kits_root = Path.cwd()

    # --list-kits: enumerate discovered kits and exit (used by the CI generator).
    if args.list_kits:
        for kit in discover_kits(kits_root):
            print(kit)
        sys.exit(0)

    ctx = resolve_context(args, kits_root)
    print_header(ctx)
    if not ctx.kits:
        print("No starter kits found (no subdirectories with mdaa.yaml). Nothing to do.")
        sys.exit(0)

    # Force all tests when explicitly requested.
    if ctx.run_all:
        reason = f"NX_RUN_ALL=true, kit={ctx.kit_filter}" if ctx.kit_filter else "NX_RUN_ALL=true"
        sys.exit(_run_all_kits(ctx.kits, kits_root, RunAllOptions(reason, ctx.shard)))

    changed_files = changed_files_or_exit(ctx.shard)
    if not changed_files:
        sys.exit(_run_all_kits(ctx.kits, kits_root, RunAllOptions("no changes detected", ctx.shard)))

    affected_packages = affected_packages_or_exit(ctx.repo_root, ctx.shard)
    selections = select_kit_tests(ctx, changed_files, affected_packages)
    print(f"\n{'-' * 70}")
    if not selections:
        print("Summary: no changes affect any starter kit. Nothing to run.")
        print(f"{'-' * 70}")
        sys.exit(0)
    sys.exit(run_selections(ctx, selections))


if __name__ == "__main__":
    main()
