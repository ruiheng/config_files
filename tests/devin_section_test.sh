#!/usr/bin/env bash

set -uo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly TEST_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/config-files-devin-test.XXXXXX")"
trap 'rm -rf "$TEST_ROOT"' EXIT

fail_test() {
    printf 'FAIL: %s\n' "$1" >&2
    exit 1
}

python_has_tomllib() {
    command -v python3 &>/dev/null \
        && python3 -c 'import tomllib' &>/dev/null
}

# Run installer functions in a subshell with an isolated HOME/XDG_CONFIG_HOME.
# $1: case dir; $2: function body
run_devin_case() {
    local case_dir="$1"
    local body="$2"

    HOME="$case_dir/home" \
        XDG_CONFIG_HOME="$case_dir/home/.config" \
        XDG_STATE_HOME="$case_dir/state" \
        XDG_DATA_HOME="$case_dir/data" \
        bash -c '
            source "$1/install.sh"
            USE_COLOR=0; RED=""; GREEN=""; YELLOW=""; BLUE=""; NC=""
            DRY_RUN=0; FORCE=0; INTERACTIVE=0
            eval "$2"
        ' _ "$REPO_ROOT" "$body"
}

test_devin_tool_creates_fresh_xdg_config() {
    local case_dir="$TEST_ROOT/devin-tool-fresh"
    local cfg="$case_dir/home/.config/agent-deck/config.toml"

    mkdir -p "$case_dir/home"
    run_devin_case "$case_dir" 'install_agent_deck_devin_tool' >/dev/null \
        || fail_test "devin tool install failed on a fresh XDG config"

    [[ -f "$cfg" ]] || fail_test "agent-deck config was not created: $cfg"
    grep -q '^\[tools\.devin\]' "$cfg" \
        || fail_test "[tools.devin] missing from fresh config"
    grep -q 'resume_flag = "--resume"' "$cfg" \
        || fail_test "resume_flag missing from fresh config"
}

test_devin_tool_append_is_idempotent() {
    local case_dir="$TEST_ROOT/devin-tool-idempotent"
    local cfg="$case_dir/home/.config/agent-deck/config.toml"
    local count

    mkdir -p "$case_dir/home"
    run_devin_case "$case_dir" 'install_agent_deck_devin_tool' >/dev/null \
        || fail_test "first devin tool install failed"
    run_devin_case "$case_dir" 'install_agent_deck_devin_tool' >/dev/null \
        || fail_test "second devin tool install failed"

    count="$(grep -c '^\[tools\.devin\]' "$cfg")"
    [[ "$count" == "1" ]] \
        || fail_test "devin tool block duplicated on re-run (count=$count)"
}

test_devin_tool_uses_legacy_path_and_handles_missing_newline() {
    local case_dir="$TEST_ROOT/devin-tool-legacy"
    local cfg="$case_dir/home/.agent-deck/config.toml"

    # Legacy path is selected only when the XDG file is absent.
    mkdir -p "$case_dir/home/.agent-deck"
    printf 'default_tool = "codex"\n[ui]\n  preview_pct = 56' > "$cfg"

    run_devin_case "$case_dir" 'install_agent_deck_devin_tool' >/dev/null \
        || fail_test "devin tool append failed on legacy config"

    grep -q '^\[tools\.devin\]' "$cfg" \
        || fail_test "[tools.devin] missing from legacy config"
    grep -q 'preview_pct = 56' "$cfg" \
        || fail_test "existing legacy config content was lost"
    ls "$case_dir"/home/.agent-deck/config.toml.backup.* >/dev/null 2>&1 \
        || fail_test "no backup created for existing agent-deck config"
    if python_has_tomllib; then
        python3 -c 'import tomllib, sys; tomllib.load(open(sys.argv[1], "rb"))' \
            "$cfg" || fail_test "merged agent-deck config is not valid TOML"
    fi
}

test_devin_tool_prefers_xdg_over_legacy() {
    local case_dir="$TEST_ROOT/devin-tool-xdg-precedence"
    local xdg_cfg="$case_dir/home/.config/agent-deck/config.toml"
    local legacy_cfg="$case_dir/home/.agent-deck/config.toml"

    mkdir -p "$case_dir/home/.config/agent-deck" "$case_dir/home/.agent-deck"
    printf 'default_tool = "codex"\n' > "$xdg_cfg"
    printf 'default_tool = "claude"\n' > "$legacy_cfg"

    run_devin_case "$case_dir" 'install_agent_deck_devin_tool' >/dev/null \
        || fail_test "devin tool append failed with both config paths present"

    grep -q '^\[tools\.devin\]' "$xdg_cfg" \
        || fail_test "[tools.devin] missing from XDG config"
    ! grep -q 'tools\.devin' "$legacy_cfg" \
        || fail_test "legacy config was modified while XDG config exists"
}

test_devin_tool_rolls_back_duplicate_table() {
    local case_dir="$TEST_ROOT/devin-tool-duplicate"
    local cfg="$case_dir/home/.config/agent-deck/config.toml"
    local before

    # A quoted-key table expresses the same [tools.devin]; the grep check
    # misses it and the appended table would duplicate it.
    python_has_tomllib || return 0

    mkdir -p "$case_dir/home/.config/agent-deck"
    printf '[tools."devin"]\ncommand = "devin-custom"\n' > "$cfg"
    before="$(cat "$cfg")"

    if run_devin_case "$case_dir" 'install_agent_deck_devin_tool' >/dev/null 2>&1; then
        fail_test "devin tool append should have failed on a duplicate table"
    fi
    [[ "$(cat "$cfg")" == "$before" ]] \
        || fail_test "agent-deck config was not restored after TOML rollback"
}

test_devin_tool_rollback_preserves_symlink() {
    local case_dir="$TEST_ROOT/devin-tool-symlink-rollback"
    local cfg="$case_dir/home/.config/agent-deck/config.toml"
    local real="$case_dir/target/real.toml"
    local before

    python_has_tomllib || return 0

    mkdir -p "$case_dir/home/.config/agent-deck" "$case_dir/target"
    printf '[tools."devin"]\ncommand = "devin-custom"\n' > "$real"
    ln -s "$real" "$cfg"
    before="$(cat "$real")"

    if run_devin_case "$case_dir" 'install_agent_deck_devin_tool' >/dev/null 2>&1; then
        fail_test "devin tool append should have failed on a duplicate table"
    fi
    [[ -L "$cfg" ]] \
        || fail_test "rollback replaced the config symlink with a regular file"
    [[ "$(cat "$real")" == "$before" ]] \
        || fail_test "rollback did not restore the symlink target's content"
}

test_devin_hook_config_creates_fresh() {
    local case_dir="$TEST_ROOT/devin-hook-fresh"
    local cfg="$case_dir/home/.config/devin/config.json"

    mkdir -p "$case_dir/home"
    run_devin_case "$case_dir" 'install_devin_session_hook_config' >/dev/null \
        || fail_test "devin hook registration failed on a fresh config"

    [[ -f "$cfg" ]] || fail_test "devin config was not created: $cfg"
    jq -e '
        [.hooks.SessionStart[]?.hooks[]? | .command? // empty
         | select(contains("devin-agentdeck-session-id"))] | length == 1
    ' "$cfg" >/dev/null \
        || fail_test "SessionStart hook entry missing from fresh devin config"
}

test_devin_hook_config_merges_preserving_keys_and_backs_up() {
    local case_dir="$TEST_ROOT/devin-hook-merge"
    local cfg="$case_dir/home/.config/devin/config.json"

    mkdir -p "$case_dir/home/.config/devin"
    cat > "$cfg" << 'JSON'
{"hooks":{"SessionStart":[{"hooks":[{"command":"'x' y","timeout":5,"type":"command"}]}]},"theme_mode":"dark"}
JSON

    run_devin_case "$case_dir" 'install_devin_session_hook_config' >/dev/null \
        || fail_test "devin hook merge failed on existing config"

    jq -e '.theme_mode == "dark"
        and ([.hooks.SessionStart[].hooks[]? | .command? // empty] | length == 2)
        and ([.hooks.SessionStart[]?.hooks[]? | .command? // empty
              | select(contains("devin-agentdeck-session-id"))] | length == 1)
    ' "$cfg" >/dev/null \
        || fail_test "devin hook merge lost existing entries or keys"
    ls "$case_dir"/home/.config/devin/config.json.backup.* >/dev/null 2>&1 \
        || fail_test "no backup created for existing devin config"
}

test_devin_hook_config_is_idempotent() {
    local case_dir="$TEST_ROOT/devin-hook-idempotent"
    local cfg="$case_dir/home/.config/devin/config.json"

    mkdir -p "$case_dir/home"
    run_devin_case "$case_dir" 'install_devin_session_hook_config' >/dev/null \
        || fail_test "first devin hook registration failed"
    run_devin_case "$case_dir" 'install_devin_session_hook_config' >/dev/null \
        || fail_test "second devin hook registration failed"

    jq -e '
        [.hooks.SessionStart[]?.hooks[]? | .command? // empty
         | select(contains("devin-agentdeck-session-id"))] | length == 1
    ' "$cfg" >/dev/null \
        || fail_test "devin hook entry duplicated on re-run"
}

test_devin_hook_config_rejects_invalid_json() {
    local case_dir="$TEST_ROOT/devin-hook-invalid"
    local cfg="$case_dir/home/.config/devin/config.json"

    mkdir -p "$case_dir/home/.config/devin"
    printf 'not json\n' > "$cfg"

    if run_devin_case "$case_dir" 'install_devin_session_hook_config' >/dev/null 2>&1; then
        fail_test "devin hook registration should fail on invalid JSON"
    fi
    [[ "$(cat "$cfg")" == "not json" ]] \
        || fail_test "invalid devin config was modified"
}

test_devin_hook_config_dry_run_writes_nothing() {
    local case_dir="$TEST_ROOT/devin-hook-dry-run"
    local cfg="$case_dir/home/.config/devin/config.json"

    mkdir -p "$case_dir/home"
    HOME="$case_dir/home" \
        XDG_CONFIG_HOME="$case_dir/home/.config" \
        bash -c '
            source "$1/install.sh"
            USE_COLOR=0; RED=""; GREEN=""; YELLOW=""; BLUE=""; NC=""
            DRY_RUN=1
            install_devin_session_hook_config
        ' _ "$REPO_ROOT" >/dev/null \
        || fail_test "devin hook dry run returned non-zero"

    [[ ! -e "$cfg" ]] || fail_test "devin hook dry run wrote config"
}

test_devin_hook_registration_skipped_when_script_missing() {
    local case_dir="$TEST_ROOT/devin-hook-gated"
    local marker="$case_dir/marker"

    mkdir -p "$case_dir/home"
    HOME="$case_dir/home" \
        XDG_CONFIG_HOME="$case_dir/home/.config" \
        XDG_STATE_HOME="$case_dir/state" \
        XDG_DATA_HOME="$case_dir/data" \
        MARKER="$marker" \
        bash -c '
            source "$1/install.sh"
            USE_COLOR=0; RED=""; GREEN=""; YELLOW=""; BLUE=""; NC=""
            DRY_RUN=0; FORCE=0; INTERACTIVE=0
            ensure_required_command() { :; }
            install_devin_cli() { :; }
            install_devin_session_hook_script() { return 1; }
            install_devin_session_hook_config() { touch "$MARKER"; }
            install_agent_deck_devin_tool() { :; }
            install_devin_section >/dev/null
        ' _ "$REPO_ROOT" >/dev/null 2>&1

    [[ ! -e "$marker" ]] \
        || fail_test "SessionStart hook was registered without its script"
}

test_devin_hook_script_installs_executable() {
    local case_dir="$TEST_ROOT/devin-hook-script"
    local hook_path="$case_dir/home/.local/bin/devin-agentdeck-session-id"

    mkdir -p "$case_dir/home"
    run_devin_case "$case_dir" 'install_devin_session_hook_script' >/dev/null \
        || fail_test "devin hook script install failed"

    [[ -f "$hook_path" && -x "$hook_path" ]] \
        || fail_test "hook script missing or not executable: $hook_path"
}

test_devin_tool_dry_run_writes_nothing() {
    local case_dir="$TEST_ROOT/devin-tool-dry-run"
    local cfg="$case_dir/home/.config/agent-deck/config.toml"

    mkdir -p "$case_dir/home"
    HOME="$case_dir/home" \
        XDG_CONFIG_HOME="$case_dir/home/.config" \
        bash -c '
            source "$1/install.sh"
            USE_COLOR=0; RED=""; GREEN=""; YELLOW=""; BLUE=""; NC=""
            DRY_RUN=1
            install_agent_deck_devin_tool
        ' _ "$REPO_ROOT" >/dev/null \
        || fail_test "devin tool dry run returned non-zero"

    [[ ! -e "$cfg" ]] || fail_test "devin tool dry run wrote config"
}

test_devin_tool_creates_fresh_xdg_config
test_devin_tool_append_is_idempotent
test_devin_tool_uses_legacy_path_and_handles_missing_newline
test_devin_tool_prefers_xdg_over_legacy
test_devin_tool_rolls_back_duplicate_table
test_devin_tool_rollback_preserves_symlink
test_devin_hook_config_creates_fresh
test_devin_hook_config_merges_preserving_keys_and_backs_up
test_devin_hook_config_is_idempotent
test_devin_hook_config_rejects_invalid_json
test_devin_hook_config_dry_run_writes_nothing
test_devin_hook_registration_skipped_when_script_missing
test_devin_hook_script_installs_executable
test_devin_tool_dry_run_writes_nothing

printf 'PASS: devin section regression tests\n'
