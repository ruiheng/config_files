import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  checkMigrationComplete,
  migrate
} from "../scripts/migrate-ai-workflow-to-agentgear.mjs";

function pathExists(filePath) {
  return fs.lstatSync(filePath, { throwIfNoEntry: false }) !== undefined;
}

function fixture() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "config-files-agentgear-migration-test-"));
  const home = path.join(temporary, "home");
  const repositoryRoot = path.join(temporary, "config_files");
  const env = {
    HOME: home,
    XDG_CONFIG_HOME: path.join(temporary, "config"),
    XDG_DATA_HOME: path.join(temporary, "data"),
    XDG_STATE_HOME: path.join(temporary, "state"),
    PATH: ""
  };
  const sharedRoot = path.join(env.XDG_DATA_HOME, "config_files", "ai-agent");
  const sharedSnapshot = `${path.join(env.XDG_STATE_HOME, "config_files", "managed-copies")}${sharedRoot}`;
  return { temporary, home, repositoryRoot, env, sharedRoot, sharedSnapshot };
}

function writeLegacySkill(item, name, live = "legacy\n", snapshot = live) {
  const source = path.join(item.sharedRoot, "skills", name);
  const baseline = path.join(item.sharedSnapshot, "skills", name);
  fs.mkdirSync(source, { recursive: true });
  fs.mkdirSync(baseline, { recursive: true });
  fs.writeFileSync(path.join(source, "SKILL.md"), live);
  fs.writeFileSync(path.join(baseline, "SKILL.md"), snapshot);
  return source;
}

function writeLegacyFile(item, relativePath, content = "legacy\n") {
  const source = path.join(item.sharedRoot, relativePath);
  const baseline = path.join(item.sharedSnapshot, relativePath);
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.mkdirSync(path.dirname(baseline), { recursive: true });
  fs.writeFileSync(source, content);
  fs.writeFileSync(baseline, content);
  return source;
}

function link(source, destination, type) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.symlinkSync(source, destination, type);
}

function run(item, overrides = {}) {
  const output = [];
  const result = migrate({
    env: item.env,
    repositoryRoot: item.repositoryRoot,
    print: message => output.push(message),
    ...overrides
  });
  return { result, output: output.join("\n") };
}

test("migration retires legacy Windows adwf launchers", () => {
  const item = fixture();
  const launchers = new Map([
    ["adwf", 'workflow_scripts="$ai_agent_root/skills/agent-deck-workflow/scripts"\n'],
    ["adwf.cmd", 'pwsh -File "%SCRIPT_DIR%adwf.ps1" %*\n'],
    ["adwf.ps1", '$WorkflowScripts = Join-Path $AiAgentRoot "skills\\agent-deck-workflow\\scripts"\n']
  ]);
  try {
    const binDir = path.join(item.home, ".local", "bin");
    fs.mkdirSync(binDir, { recursive: true });
    for (const [name, content] of launchers) {
      fs.writeFileSync(path.join(binDir, name), content);
    }

    const { output } = run(item);

    for (const name of launchers.keys()) {
      assert.equal(pathExists(path.join(binDir, name)), false);
    }
    assert.match(output, /retire legacy launcher/);
    assert.doesNotThrow(() => checkMigrationComplete({
      env: item.env,
      repositoryRoot: item.repositoryRoot
    }));
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration retires a legacy CMD with a verified linked PS1 companion", () => {
  const item = fixture();
  const binDir = path.join(item.home, ".local", "bin");
  const cmd = path.join(binDir, "adwf.cmd");
  const ps1 = path.join(binDir, "adwf.ps1");
  const source = path.join(item.repositoryRoot, "ai-agent", "bin", "adwf.ps1");
  try {
    fs.mkdirSync(source, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(cmd, 'pwsh -File "%SCRIPT_DIR%adwf.ps1" %*\n');
    link(source, ps1, process.platform === "win32" ? "junction" : "dir");
    fs.rmSync(source, { recursive: true, force: true });

    run(item);

    assert.equal(pathExists(cmd), false);
    assert.equal(pathExists(ps1), false);
    assert.doesNotThrow(() => checkMigrationComplete({
      env: item.env,
      repositoryRoot: item.repositoryRoot
    }));
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration preserves externally managed Windows adwf launchers", () => {
  const item = fixture();
  const binDir = path.join(item.home, ".local", "bin");
  const cmd = path.join(binDir, "adwf.cmd");
  const ps1 = path.join(binDir, "adwf.ps1");
  try {
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(cmd, 'pwsh -File "%SCRIPT_DIR%adwf.ps1" %*\n');
    fs.writeFileSync(ps1, '$AgentgearRoot = Split-Path -Parent $PSCommandPath\n');

    run(item);

    assert.equal(pathExists(cmd), true);
    assert.equal(pathExists(ps1), true);
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration retires deprecated check-agent-mail links", () => {
  const item = fixture();
  const source = path.join(
    item.repositoryRoot,
    "ai-agent",
    "skills",
    "check-agent-mail"
  );
  const installed = path.join(item.home, ".codex", "skills", "check-agent-mail");
  try {
    fs.mkdirSync(source, { recursive: true });
    link(source, installed, process.platform === "win32" ? "junction" : "dir");
    fs.rmSync(source, { recursive: true, force: true });

    run(item);

    assert.equal(pathExists(installed), false);
    assert.doesNotThrow(() => checkMigrationComplete({
      env: item.env,
      repositoryRoot: item.repositoryRoot
    }));
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration replaces verified links and preserves policy and profile state", t => {
  if (process.platform === "win32") return t.skip("POSIX legacy links only");
  const item = fixture();
  const generalSkill = path.join(item.home, ".agents", "skills", "delegate-code-task");
  const claudeSkill = path.join(item.home, ".claude", "skills", "delegate-code-task");
  const openCodeSkill = path.join(item.home, ".config", "opencode", "skills", "delegate-code-task");
  const retiredSkill = path.join(item.home, ".agents", "skills", "agent-deck-workflow");
  const helper = path.join(item.home, ".local", "bin", "adwf-send-and-wake");
  const policy = path.join(item.home, ".codex", "rules", "agent-deck-workflow.rules");
  const oldProfile = path.join(item.env.XDG_CONFIG_HOME, "ai-agent", "config", "tool-profiles.local.toml");
  const newProfile = path.join(item.env.XDG_CONFIG_HOME, "agentgear", "tool-profiles.local.toml");
  try {
    const activeSource = writeLegacySkill(item, "delegate-code-task");
    const retiredSource = writeLegacySkill(item, "agent-deck-workflow");
    const helperSource = writeLegacyFile(
      item,
      "skills/agent-deck-workflow/scripts/adwf-send-and-wake.sh"
    );
    const policySource = writeLegacyFile(
      item,
      "codex/rules/agent-deck-workflow.rules",
      "prefix_rule([\"~/.local/bin/adwf-send-and-wake\"])\n"
    );
    link(activeSource, generalSkill, "dir");
    link(activeSource, claudeSkill, "dir");
    link(activeSource, openCodeSkill, "dir");
    link(retiredSource, retiredSkill, "dir");
    link(helperSource, helper);
    link(policySource, policy);
    fs.mkdirSync(path.dirname(oldProfile), { recursive: true });
    fs.writeFileSync(oldProfile, "[roles]\ncoder = \"local\"\n");

    const output = [];
    migrate({
      env: item.env,
      repositoryRoot: item.repositoryRoot,
      print: message => output.push(message)
    });

    assert.equal(pathExists(generalSkill), false);
    assert.equal(pathExists(claudeSkill), false);
    assert.equal(pathExists(openCodeSkill), false);
    assert.equal(pathExists(retiredSkill), false);
    assert.equal(pathExists(helper), false);
    assert.equal(fs.lstatSync(policy).isSymbolicLink(), false);
    assert.equal(fs.readFileSync(policy, "utf8"), fs.readFileSync(policySource, "utf8"));
    assert.equal(fs.readFileSync(newProfile, "utf8"), "[roles]\ncoder = \"local\"\n");
    assert.equal(pathExists(oldProfile), false);
    assert.doesNotMatch(output.join("\n"), /agentgear install|permissions init/i);

    fs.writeFileSync(newProfile, "[roles]\ncoder = \"updated\"\n");
    assert.doesNotThrow(() => checkMigrationComplete({
      env: item.env,
      repositoryRoot: item.repositoryRoot
    }));
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration retires an identical legacy profile without rewriting the destination", t => {
  if (process.platform === "win32") return t.skip("POSIX migration semantics only");
  const item = fixture();
  const oldProfile = path.join(item.env.XDG_CONFIG_HOME, "ai-agent", "config", "tool-profiles.local.toml");
  const newProfile = path.join(item.env.XDG_CONFIG_HOME, "agentgear", "tool-profiles.local.toml");
  try {
    fs.mkdirSync(path.dirname(oldProfile), { recursive: true });
    fs.mkdirSync(path.dirname(newProfile), { recursive: true });
    fs.writeFileSync(oldProfile, "[roles]\ncoder = \"same\"\n", { mode: 0o600 });
    fs.writeFileSync(newProfile, "[roles]\ncoder = \"same\"\n", { mode: 0o644 });

    const before = fs.statSync(newProfile);
    run(item);

    assert.equal(pathExists(oldProfile), false);
    assert.equal(fs.readFileSync(newProfile, "utf8"), "[roles]\ncoder = \"same\"\n");
    assert.equal(fs.statSync(newProfile).mode & 0o777, before.mode & 0o777);
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration preserves divergent profiles and requires manual resolution", t => {
  if (process.platform === "win32") return t.skip("POSIX migration semantics only");
  const item = fixture();
  const oldProfile = path.join(item.env.XDG_CONFIG_HOME, "ai-agent", "config", "tool-profiles.local.toml");
  const newProfile = path.join(item.env.XDG_CONFIG_HOME, "agentgear", "tool-profiles.local.toml");
  try {
    fs.mkdirSync(path.dirname(oldProfile), { recursive: true });
    fs.mkdirSync(path.dirname(newProfile), { recursive: true });
    fs.writeFileSync(oldProfile, "legacy\n");
    fs.writeFileSync(newProfile, "agentgear\n");

    assert.throws(() => run(item), /profiles differ/);
    assert.equal(fs.readFileSync(oldProfile, "utf8"), "legacy\n");
    assert.equal(fs.readFileSync(newProfile, "utf8"), "agentgear\n");
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration preflights every shared artifact before moving any link", t => {
  if (process.platform === "win32") return t.skip("POSIX legacy links only");
  const item = fixture();
  const earlier = path.join(item.home, ".agents", "skills", "delegate-code-task");
  const later = path.join(item.home, ".claude", "skills", "review-code");
  try {
    const unchanged = writeLegacySkill(item, "delegate-code-task");
    const changed = writeLegacySkill(item, "review-code", "changed\n", "baseline\n");
    link(unchanged, earlier, "dir");
    link(changed, later, "dir");

    assert.throws(() => run(item), /locally changed or unverifiable/);
    assert.equal(fs.readlinkSync(earlier), unchanged);
    assert.equal(fs.readlinkSync(later), changed);
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration restores legacy state when a local operation fails", t => {
  if (process.platform === "win32") return t.skip("POSIX legacy links only");
  const item = fixture();
  const skill = path.join(item.home, ".agents", "skills", "delegate-code-task");
  const policy = path.join(item.home, ".gemini", "policies", "agent-deck-workflow.toml");
  const oldProfile = path.join(item.env.XDG_CONFIG_HOME, "ai-agent", "config", "tool-profiles.local.toml");
  const newProfile = path.join(item.env.XDG_CONFIG_HOME, "agentgear", "tool-profiles.local.toml");
  const profileDirectory = path.dirname(newProfile);
  const originalMkdirSync = fs.mkdirSync;
  try {
    const skillSource = writeLegacySkill(item, "delegate-code-task");
    const policySource = writeLegacyFile(
      item,
      "gemini/policies/agent-deck-workflow.toml",
      "commandPrefix = [\"~/.local/bin/adwf-send-and-wake\"]\n"
    );
    link(skillSource, skill, "dir");
    link(policySource, policy);
    fs.mkdirSync(path.dirname(oldProfile), { recursive: true });
    fs.writeFileSync(oldProfile, "[roles]\ncoder = \"local\"\n");

    fs.mkdirSync = (directory, options) => {
      if (path.resolve(directory) === path.resolve(profileDirectory)) {
        throw new Error("injected local write failure");
      }
      return originalMkdirSync(directory, options);
    };

    assert.throws(() => run(item), /injected local write failure/);
    assert.equal(fs.readlinkSync(skill), skillSource);
    assert.equal(fs.readlinkSync(policy), policySource);
    assert.equal(fs.readFileSync(oldProfile, "utf8"), "[roles]\ncoder = \"local\"\n");
    assert.equal(pathExists(newProfile), false);
  } finally {
    fs.mkdirSync = originalMkdirSync;
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration preserves the legacy profile when initial staging fails", t => {
  if (process.platform === "win32") return t.skip("POSIX migration semantics only");
  const item = fixture();
  const oldProfile = path.join(item.env.XDG_CONFIG_HOME, "ai-agent", "config", "tool-profiles.local.toml");
  const newProfile = path.join(item.env.XDG_CONFIG_HOME, "agentgear", "tool-profiles.local.toml");
  const originalRenameSync = fs.renameSync;
  try {
    fs.mkdirSync(path.dirname(oldProfile), { recursive: true });
    fs.writeFileSync(oldProfile, "legacy profile\n", { mode: 0o600 });

    fs.renameSync = (source, destination) => {
      if (path.resolve(source) === path.resolve(oldProfile)) {
        throw new Error("injected staging rename failure");
      }
      return originalRenameSync(source, destination);
    };

    assert.throws(() => run(item), /injected staging rename failure/);
    assert.equal(fs.readFileSync(oldProfile, "utf8"), "legacy profile\n");
    assert.equal(fs.statSync(oldProfile).mode & 0o777, 0o600);
    assert.equal(pathExists(newProfile), false);
  } finally {
    fs.renameSync = originalRenameSync;
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration preserves the legacy profile when backup allocation fails", t => {
  if (process.platform === "win32") return t.skip("POSIX migration semantics only");
  const item = fixture();
  const oldProfile = path.join(item.env.XDG_CONFIG_HOME, "ai-agent", "config", "tool-profiles.local.toml");
  const newProfile = path.join(item.env.XDG_CONFIG_HOME, "agentgear", "tool-profiles.local.toml");
  const backupPrefix = `.${path.basename(oldProfile)}.config-files-migration.`;
  const originalLstatSync = fs.lstatSync;
  try {
    fs.mkdirSync(path.dirname(oldProfile), { recursive: true });
    fs.writeFileSync(oldProfile, "legacy profile\n");

    fs.lstatSync = (filePath, options) => {
      if (path.basename(filePath).startsWith(backupPrefix)) {
        throw new Error("injected backup allocation failure");
      }
      return originalLstatSync(filePath, options);
    };

    assert.throws(() => run(item), /injected backup allocation failure/);
    assert.equal(fs.readFileSync(oldProfile, "utf8"), "legacy profile\n");
    assert.equal(pathExists(newProfile), false);
  } finally {
    fs.lstatSync = originalLstatSync;
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration removes a partial replacement when the original path was absent", t => {
  if (process.platform === "win32") return t.skip("POSIX migration semantics only");
  const item = fixture();
  const oldProfile = path.join(item.env.XDG_CONFIG_HOME, "ai-agent", "config", "tool-profiles.local.toml");
  const newProfile = path.join(item.env.XDG_CONFIG_HOME, "agentgear", "tool-profiles.local.toml");
  const originalWriteFileSync = fs.writeFileSync;
  try {
    fs.mkdirSync(path.dirname(oldProfile), { recursive: true });
    fs.writeFileSync(oldProfile, "legacy profile\n");

    fs.writeFileSync = (filePath, ...argumentsList) => {
      const result = originalWriteFileSync(filePath, ...argumentsList);
      if (path.resolve(filePath) === path.resolve(newProfile)) {
        throw new Error("injected partial replacement failure");
      }
      return result;
    };

    assert.throws(() => run(item), /injected partial replacement failure/);
    assert.equal(fs.readFileSync(oldProfile, "utf8"), "legacy profile\n");
    assert.equal(pathExists(newProfile), false);
  } finally {
    fs.writeFileSync = originalWriteFileSync;
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration blocks links to checkout artifacts that still exist", t => {
  if (process.platform === "win32") return t.skip("POSIX legacy links only");
  const item = fixture();
  const source = path.join(item.repositoryRoot, "ai-agent", "skills", "delegate-code-task");
  const skill = path.join(item.home, ".agents", "skills", "delegate-code-task");
  try {
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, "SKILL.md"), "checkout\n");
    link(source, skill, "dir");

    assert.throws(() => run(item), /locally retained or unverifiable Config Files checkout artifact/);
    assert.equal(fs.readlinkSync(skill), source);
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration blocks links to a moved Config Files checkout", t => {
  if (process.platform === "win32") return t.skip("POSIX legacy links only");
  const item = fixture();
  const source = path.join(
    item.temporary,
    "old-config_files",
    "ai-agent",
    "skills",
    "delegate-code-task"
  );
  const skill = path.join(item.home, ".agents", "skills", "delegate-code-task");
  try {
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, "SKILL.md"), "old checkout\n");
    link(source, skill, "dir");

    assert.throws(
      () => run(item),
      /unverified Config Files checkout link requires manual relocation/
    );
    assert.throws(
      () => checkMigrationComplete({ env: item.env, repositoryRoot: item.repositoryRoot }),
      /unverified Config Files checkout link requires manual relocation/
    );
    assert.equal(fs.readlinkSync(skill), source);
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration blocks moved checkout helper and policy links", t => {
  if (process.platform === "win32") return t.skip("POSIX legacy links only");
  const item = fixture();
  const oldCatalog = path.join(item.temporary, "old-config_files", "ai-agent");
  const artifacts = [
    {
      source: path.join(
        oldCatalog,
        "skills",
        "agent-deck-workflow",
        "scripts",
        "adwf-send-and-wake.sh"
      ),
      destination: path.join(item.home, ".local", "bin", "adwf-send-and-wake"),
      content: "helper\n"
    },
    {
      source: path.join(oldCatalog, "codex", "rules", "agent-deck-workflow.rules"),
      destination: path.join(item.home, ".codex", "rules", "agent-deck-workflow.rules"),
      content: "codex policy\n"
    },
    {
      source: path.join(oldCatalog, ".gemini", "policies", "agent-deck-workflow.toml"),
      destination: path.join(item.home, ".gemini", "policies", "agent-deck-workflow.toml")
    }
  ];
  try {
    for (const artifact of artifacts) {
      if (artifact.content) {
        fs.mkdirSync(path.dirname(artifact.source), { recursive: true });
        fs.writeFileSync(artifact.source, artifact.content);
      }
      link(artifact.source, artifact.destination);
    }

    assert.throws(() => run(item), error => {
      for (const artifact of artifacts) assert.ok(error.message.includes(artifact.destination));
      return true;
    });
    assert.throws(
      () => checkMigrationComplete({ env: item.env, repositoryRoot: item.repositoryRoot }),
      /unverified Config Files checkout link requires manual relocation/
    );
    for (const artifact of artifacts) {
      assert.equal(fs.readlinkSync(artifact.destination), artifact.source);
    }
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration ignores unrelated helper and policy links", t => {
  if (process.platform === "win32") return t.skip("POSIX legacy links only");
  const item = fixture();
  const artifacts = [
    {
      source: path.join(item.temporary, "user-tools", "adwf-send-and-wake"),
      destination: path.join(item.home, ".local", "bin", "adwf-send-and-wake")
    },
    {
      source: path.join(item.temporary, "user-policies", "agent-deck-workflow.rules"),
      destination: path.join(item.home, ".codex", "rules", "agent-deck-workflow.rules")
    }
  ];
  try {
    for (const artifact of artifacts) link(artifact.source, artifact.destination);

    assert.doesNotThrow(() => run(item));
    assert.doesNotThrow(
      () => checkMigrationComplete({ env: item.env, repositoryRoot: item.repositoryRoot })
    );
    for (const artifact of artifacts) {
      assert.equal(fs.readlinkSync(artifact.destination), artifact.source);
    }
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration retires exact checkout links after their sources are removed", t => {
  if (process.platform === "win32") return t.skip("POSIX legacy links only");
  const item = fixture();
  const source = path.join(item.repositoryRoot, "ai-agent", "skills", "delegate-code-task");
  const skill = path.join(item.home, ".agents", "skills", "delegate-code-task");
  try {
    link(source, skill, "dir");

    run(item);
    assert.equal(pathExists(skill), false);
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration blocks local-only skills instead of retiring them", t => {
  if (process.platform === "win32") return t.skip("POSIX legacy links only");
  const item = fixture();
  const source = path.join(item.repositoryRoot, "ai-agent", "skills", "ast-grep");
  const skill = path.join(item.home, ".agents", "skills", "ast-grep");
  try {
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, "SKILL.md"), "local\n");
    link(source, skill, "dir");

    assert.throws(() => run(item), /local or unsupported skill requires manual relocation/);
    assert.equal(fs.readlinkSync(skill), source);
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration inspects a linked skills root for local-only skills", t => {
  if (process.platform === "win32") return t.skip("POSIX legacy links only");
  const item = fixture();
  const skillsRoot = path.join(item.home, ".agents", "skills");
  try {
    writeLegacySkill(item, "delegate-code-task");
    writeLegacySkill(item, "ast-grep");
    link(path.join(item.sharedRoot, "skills"), skillsRoot, "dir");

    assert.throws(() => run(item), /ast-grep/);
    assert.equal(fs.readlinkSync(skillsRoot), path.join(item.sharedRoot, "skills"));
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration check is read-only and rejects pending legacy links", t => {
  if (process.platform === "win32") return t.skip("POSIX legacy links only");
  const item = fixture();
  const skill = path.join(item.home, ".agents", "skills", "delegate-code-task");
  try {
    const source = writeLegacySkill(item, "delegate-code-task");
    link(source, skill, "dir");

    assert.throws(
      () => checkMigrationComplete({ env: item.env, repositoryRoot: item.repositoryRoot }),
      /require migration before updating AI config/
    );
    assert.equal(fs.readlinkSync(skill), source);
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});

test("migration dry run is read-only", t => {
  if (process.platform === "win32") return t.skip("POSIX legacy links only");
  const item = fixture();
  const skill = path.join(item.home, ".agents", "skills", "delegate-code-task");
  try {
    const source = writeLegacySkill(item, "delegate-code-task");
    link(source, skill, "dir");

    const { output } = run(item, { dryRun: true });

    assert.equal(fs.readlinkSync(skill), source);
    assert.match(output, /Dry run complete/);
  } finally {
    fs.rmSync(item.temporary, { recursive: true, force: true });
  }
});
