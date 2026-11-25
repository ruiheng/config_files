#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const LEGACY_SKILL_ROOTS = [
  [".agents", "skills"],
  [".claude", "skills"],
  [".codex", "skills"],
  [".gemini", "skills"],
  [".gemini", "antigravity-cli", "skills"],
  [".kiro", "skills"]
];

const LEGACY_HELPERS = [
  {
    name: "agent-deck-workflow-init-permissions",
    relativePath: "skills/agent-deck-workflow/scripts/agent-deck-workflow-init-permissions.sh"
  },
  {
    name: "adwf-send-and-wake",
    relativePath: "skills/agent-deck-workflow/scripts/adwf-send-and-wake.sh"
  },
  {
    name: "adwf",
    relativePath: "bin/adwf",
    contentPattern: /skills[\\/]+agent-deck-workflow[\\/]+scripts/
  },
  {
    name: "adwf.cmd",
    relativePath: "bin/adwf.cmd",
    contentPattern: /adwf\.ps1/i,
    companion: {
      name: "adwf.ps1",
      relativePath: "bin/adwf.ps1",
      contentPattern: /skills[\\/]+agent-deck-workflow[\\/]+scripts/
    }
  },
  {
    name: "adwf.ps1",
    relativePath: "bin/adwf.ps1",
    contentPattern: /skills[\\/]+agent-deck-workflow[\\/]+scripts/
  }
];

// Exact workflow skill names retired from Config Files. Anything else under
// ai-agent/skills is local state and must be relocated manually.
const RETIRED_CONFIG_FILES_SKILLS = new Set([
  "agent-deck",
  "agent-deck-workflow",
  "browser-test",
  "browser-test-request",
  "check-agent-mail",
  "check-waypost-messages",
  "code-health-review",
  "commit-staged",
  "delegate-code-task",
  "delegate-task",
  "dispatch-plan",
  "execute-plan",
  "explain-for-me",
  "explore-defects",
  "handoff",
  "plan-report",
  "planner-closeout",
  "refactor-review",
  "refactor-review-request",
  "review-closeout",
  "review-code",
  "review-request",
  "roundtable",
  "roundtable-participant",
  "simplify-review",
  "tech-design-assessment",
  "tech-design-review",
  "tech-design-review-request",
  "tech-design-review-workflow"
]);

let temporarySequence = 0;

function fail(message) {
  throw new Error(message);
}

function pathInfo(filePath) {
  return fs.lstatSync(filePath, { throwIfNoEntry: false });
}

function exists(filePath) {
  return pathInfo(filePath) !== undefined;
}

function regularFileInfo(filePath) {
  const info = pathInfo(filePath);
  return info?.isFile() && !info.isSymbolicLink() ? info : null;
}

function comparablePath(filePath) {
  let current = path.resolve(filePath);
  const missingTail = [];
  while (true) {
    try {
      return path.join(fs.realpathSync(current), ...missingTail);
    } catch (error) {
      if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw error;
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(filePath);
      missingTail.unshift(path.basename(current));
      current = parent;
    }
  }
}

function linkTarget(linkPath) {
  const target = fs.readlinkSync(linkPath);
  return comparablePath(path.isAbsolute(target)
    ? target
    : path.resolve(path.dirname(linkPath), target));
}

function matchingLinkSource(linkPath, candidates) {
  if (!pathInfo(linkPath)?.isSymbolicLink()) return null;
  const actual = linkTarget(linkPath);
  return candidates.find(candidate => actual === comparablePath(candidate)) ?? null;
}

function looksLikeLegacyCheckout(linkPath, relativeRoots = ["skills"]) {
  if (!pathInfo(linkPath)?.isSymbolicLink()) return false;
  const target = linkTarget(linkPath).split(path.sep).join("/");
  return relativeRoots.some(relativeRoot => {
    const normalized = relativeRoot.split(path.sep).join("/").replace(/^\/+|\/+$/g, "");
    const marker = `/ai-agent/${normalized}`;
    return target.endsWith(marker) || target.includes(`${marker}/`);
  });
}

function walkEntries(rootDir, relative = "") {
  const current = path.join(rootDir, relative);
  const result = [];
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    const entryRelative = path.join(relative, entry.name);
    const entryPath = path.join(rootDir, entryRelative);
    if (entry.isDirectory()) {
      result.push({ type: "directory", relative: entryRelative, filePath: entryPath });
      result.push(...walkEntries(rootDir, entryRelative));
    } else if (entry.isSymbolicLink()) {
      result.push({ type: "link", relative: entryRelative, filePath: entryPath });
    } else if (entry.isFile()) {
      result.push({ type: "file", relative: entryRelative, filePath: entryPath });
    }
  }
  return result;
}

function directoryFingerprint(rootDir) {
  const hash = crypto.createHash("sha256");
  const entries = walkEntries(rootDir).sort((left, right) =>
    Buffer.compare(Buffer.from(left.relative), Buffer.from(right.relative)));
  for (const entry of entries) {
    hash.update(`${entry.type}\0${entry.relative.split(path.sep).join("/")}\0`);
    if (entry.type === "file") {
      hash.update((fs.statSync(entry.filePath).mode & 0o777).toString(8));
      hash.update("\0");
      hash.update(fs.readFileSync(entry.filePath));
      hash.update("\0");
    } else if (entry.type === "link") {
      hash.update(fs.readlinkSync(entry.filePath));
      hash.update("\0");
    }
  }
  return hash.digest("hex");
}

function sameRegularFile(left, right, compareMode = true) {
  const leftInfo = regularFileInfo(left);
  const rightInfo = regularFileInfo(right);
  if (!leftInfo || !rightInfo) return false;
  if (compareMode && (leftInfo.mode & 0o777) !== (rightInfo.mode & 0o777)) return false;
  return Buffer.compare(fs.readFileSync(left), fs.readFileSync(right)) === 0;
}

function sameLegacyArtifact(snapshotPath, livePath) {
  const snapshotInfo = pathInfo(snapshotPath);
  const liveInfo = pathInfo(livePath);
  if (!snapshotInfo || !liveInfo || snapshotInfo.isSymbolicLink() || liveInfo.isSymbolicLink()) {
    return false;
  }
  if (snapshotInfo.isFile() && liveInfo.isFile()) {
    return sameRegularFile(snapshotPath, livePath);
  }
  if (snapshotInfo.isDirectory() && liveInfo.isDirectory()) {
    try {
      return directoryFingerprint(snapshotPath) === directoryFingerprint(livePath);
    } catch {
      return false;
    }
  }
  return false;
}

export function migrationPaths({
  env = process.env,
  repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
} = {}) {
  const home = env.HOME || os.homedir();
  const dataHome = env.XDG_DATA_HOME || path.join(home, ".local", "share");
  const stateHome = env.XDG_STATE_HOME || path.join(home, ".local", "state");
  const configHome = env.XDG_CONFIG_HOME || path.join(home, ".config");
  const sharedInstallRoot = path.join(dataHome, "config_files");
  const sharedRoot = path.join(sharedInstallRoot, "ai-agent");
  return {
    home,
    configHome,
    repositoryRoot,
    catalogRoot: path.join(repositoryRoot, "ai-agent"),
    sharedInstallRoot,
    sharedRoot,
    sharedSnapshot: `${path.join(stateHome, "config_files", "managed-copies")}${sharedRoot}`
  };
}

function sourceCandidates(paths, relativePath) {
  return [
    path.join(paths.sharedRoot, relativePath),
    path.join(paths.catalogRoot, relativePath)
  ];
}

function addAction(plan, action) {
  if (plan.actionPaths.has(action.filePath)) return;
  plan.actionPaths.add(action.filePath);
  plan.actions.push(action);
}

function addLegacyLinkAction(plan, paths, { filePath, relativePath, source }) {
  const sharedSource = path.join(paths.sharedRoot, relativePath);
  const catalogSource = path.join(paths.catalogRoot, relativePath);
  if (comparablePath(source) === comparablePath(catalogSource) && exists(catalogSource)) {
    plan.blockers.push(
      `locally retained or unverifiable Config Files checkout artifact: ${catalogSource}`
    );
    return;
  }
  if (comparablePath(source) === comparablePath(sharedSource) && exists(sharedSource)) {
    const snapshot = path.join(paths.sharedSnapshot, relativePath);
    if (!sameLegacyArtifact(snapshot, sharedSource)) {
      plan.blockers.push(
        `locally changed or unverifiable Config Files workflow artifact: ${sharedSource}`
      );
      return;
    }
  }
  addAction(plan, { type: "remove-link", filePath });
}

function blockUnverifiedCheckout(plan, filePath, relativeRoots) {
  if (looksLikeLegacyCheckout(filePath, relativeRoots)) {
    plan.blockers.push(
      `unverified Config Files checkout link requires manual relocation before migration: ${filePath} -> ${fs.readlinkSync(filePath)}`
    );
  }
}

function blockLocalSkill(plan, filePath, source) {
  plan.blockers.push(
    `local or unsupported skill requires manual relocation before migration: ${filePath} -> ${source}`
  );
}

function blockLocalSkillsInLinkedRoot(plan, root, source) {
  const sourceInfo = pathInfo(source);
  if (!sourceInfo) return false;
  if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) {
    plan.blockers.push(`legacy skills root is not a regular directory: ${source}`);
    return true;
  }

  let blocked = false;
  let entries;
  try {
    entries = fs.readdirSync(source, { withFileTypes: true });
  } catch (error) {
    plan.blockers.push(`could not inspect legacy skills root ${source}: ${error.message}`);
    return true;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (RETIRED_CONFIG_FILES_SKILLS.has(entry.name)) continue;
    blockLocalSkill(plan, path.join(root, entry.name), path.join(source, entry.name));
    blocked = true;
  }
  return blocked;
}

function scanLegacySkillRoot(plan, paths, root) {
  const rootInfo = pathInfo(root);
  if (!rootInfo) return;

  if (rootInfo.isSymbolicLink()) {
    const source = matchingLinkSource(root, sourceCandidates(paths, "skills"));
    if (source) {
      if (!blockLocalSkillsInLinkedRoot(plan, root, source)) {
        addLegacyLinkAction(plan, paths, { filePath: root, relativePath: "skills", source });
      }
    } else {
      blockUnverifiedCheckout(plan, root);
    }
    return;
  }
  if (!rootInfo.isDirectory()) return;

  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (error) {
    plan.blockers.push(`could not inspect legacy skill directory ${root}: ${error.message}`);
    return;
  }
  for (const entry of entries) {
    if (!entry.isSymbolicLink()) continue;
    const filePath = path.join(root, entry.name);
    const relativePath = path.posix.join("skills", entry.name);
    const source = matchingLinkSource(filePath, sourceCandidates(paths, relativePath));
    if (source) {
      if (RETIRED_CONFIG_FILES_SKILLS.has(entry.name)) {
        addLegacyLinkAction(plan, paths, { filePath, relativePath, source });
      } else {
        blockLocalSkill(plan, filePath, source);
      }
    } else {
      blockUnverifiedCheckout(plan, filePath);
    }
  }
}

function matchLegacyHelper(paths, filePath, helper) {
  const source = matchingLinkSource(filePath, sourceCandidates(paths, helper.relativePath));
  if (source) return { type: "link", source };

  const info = regularFileInfo(filePath);
  if (info && helper.contentPattern?.test(fs.readFileSync(filePath, "utf8"))) {
    return { type: "file" };
  }
  return null;
}

function addLegacyHelperAction(plan, paths, filePath, helper, match) {
  if (match.type === "link") {
    addLegacyLinkAction(plan, paths, {
      filePath,
      relativePath: helper.relativePath,
      source: match.source
    });
  } else {
    addAction(plan, { type: "remove-file", filePath });
  }
}

function scanLegacyHelpers(plan, paths) {
  for (const helper of LEGACY_HELPERS) {
    const filePath = path.join(paths.home, ".local", "bin", helper.name);
    const match = matchLegacyHelper(paths, filePath, helper);
    if (match?.type === "file" && helper.companion) {
      const companionPath = path.join(paths.home, ".local", "bin", helper.companion.name);
      const companionMatch = matchLegacyHelper(paths, companionPath, helper.companion);
      if (!companionMatch) {
        blockUnverifiedCheckout(plan, filePath, ["skills", "bin"]);
        continue;
      }
    }

    if (match) {
      addLegacyHelperAction(plan, paths, filePath, helper, match);
      continue;
    }

    blockUnverifiedCheckout(plan, filePath, ["skills", "bin"]);
  }
}

function scanLegacyPolicy(plan, filePath, candidates, checkoutRoots) {
  const source = matchingLinkSource(filePath, candidates);
  if (!source) {
    blockUnverifiedCheckout(plan, filePath, checkoutRoots);
    return;
  }
  const followed = fs.statSync(filePath, { throwIfNoEntry: false });
  if (!followed) {
    addAction(plan, { type: "remove-link", filePath });
    return;
  }
  if (!followed.isFile()) {
    plan.blockers.push(`legacy policy link does not resolve to a regular file: ${filePath}`);
    return;
  }
  addAction(plan, {
    type: "materialize-policy",
    filePath,
    content: fs.readFileSync(filePath),
    mode: followed.mode & 0o777
  });
}

function scanLegacyPolicies(plan, paths) {
  const codexRelative = "codex/rules/agent-deck-workflow.rules";
  const geminiRelative = "gemini/policies/agent-deck-workflow.toml";
  scanLegacyPolicy(
    plan,
    path.join(paths.home, ".codex", "rules", "agent-deck-workflow.rules"),
    [
      ...sourceCandidates(paths, codexRelative),
      ...sourceCandidates(paths, `.codex/rules/agent-deck-workflow.rules`)
    ],
    ["codex/rules", ".codex/rules"]
  );
  scanLegacyPolicy(
    plan,
    path.join(paths.home, ".gemini", "policies", "agent-deck-workflow.toml"),
    [
      ...sourceCandidates(paths, geminiRelative),
      ...sourceCandidates(paths, `.gemini/policies/agent-deck-workflow.toml`),
      path.join(
        paths.sharedInstallRoot,
        "ai-rules-preserved",
        "gemini",
        "policies",
        "agent-deck-workflow.toml"
      )
    ],
    ["gemini/policies", ".gemini/policies"]
  );
}

function scanLegacyToolProfile(plan, paths) {
  const source = path.join(paths.configHome, "ai-agent", "config", "tool-profiles.local.toml");
  const destination = path.join(paths.configHome, "agentgear", "tool-profiles.local.toml");
  const sourceInfo = pathInfo(source);
  if (!sourceInfo) return;
  if (!sourceInfo.isFile() || sourceInfo.isSymbolicLink()) {
    plan.blockers.push(`legacy tool profile is not a regular file: ${source}`);
    return;
  }
  const destinationInfo = pathInfo(destination);
  if (!destinationInfo) {
    plan.profile = {
      source,
      destination,
      content: fs.readFileSync(source),
      mode: sourceInfo.mode & 0o777,
      copyDestination: true
    };
    return;
  }
  if (!destinationInfo.isFile() || destinationInfo.isSymbolicLink()) {
    plan.blockers.push(`Agentgear tool profile is not a regular file: ${destination}`);
    return;
  }
  if (!sameRegularFile(source, destination, false)) {
    plan.blockers.push(
      `legacy and Agentgear tool profiles differ; reconcile them, then remove the legacy source or make both files identical: ${source} -> ${destination}`
    );
    return;
  }
  plan.profile = {
    source,
    destination,
    copyDestination: false
  };
}

export function planMigration(options = {}) {
  const paths = migrationPaths(options);
  const plan = {
    paths,
    actions: [],
    actionPaths: new Set(),
    blockers: [],
    profile: null
  };
  for (const relative of LEGACY_SKILL_ROOTS) {
    scanLegacySkillRoot(plan, paths, path.join(paths.home, ...relative));
  }
  const legacyOpenCode = path.join(paths.home, ".config", "opencode", "skills");
  scanLegacySkillRoot(plan, paths, legacyOpenCode);
  const configuredOpenCode = path.join(paths.configHome, "opencode", "skills");
  if (configuredOpenCode !== legacyOpenCode) {
    scanLegacySkillRoot(plan, paths, configuredOpenCode);
  }
  scanLegacyHelpers(plan, paths);
  scanLegacyPolicies(plan, paths);
  scanLegacyToolProfile(plan, paths);
  return plan;
}

function removePath(filePath) {
  const info = pathInfo(filePath);
  if (!info) return;
  if (info.isSymbolicLink() || !info.isDirectory()) {
    fs.unlinkSync(filePath);
  } else {
    fs.rmSync(filePath, { recursive: true, force: true });
  }
}

function backupPath(filePath) {
  let candidate;
  do {
    temporarySequence += 1;
    candidate = path.join(
      path.dirname(filePath),
      `.${path.basename(filePath)}.config-files-migration.${process.pid}.${Date.now()}.${temporarySequence}`
    );
  } while (exists(candidate));
  return candidate;
}

function createTransaction() {
  const entries = [];
  let settled = false;
  return {
    replace(filePath, write) {
      if (settled) fail("migration transaction is already settled");
      const entry = { filePath, backup: null, phase: "unknown" };
      try {
        if (exists(filePath)) {
          entry.phase = "present";
          entry.backup = backupPath(filePath);
          fs.renameSync(filePath, entry.backup);
          entry.phase = "staged";
        } else {
          entry.phase = "absent";
        }
        write();
        entries.push(entry);
      } catch (error) {
        try {
          if (entry.phase === "absent" || entry.phase === "staged") removePath(filePath);
          if (entry.phase === "staged" && exists(entry.backup)) {
            fs.renameSync(entry.backup, filePath);
          }
        } catch (restoreError) {
          error.message += `; additionally failed to restore ${filePath}: ${restoreError.message}`;
        }
        throw error;
      }
    },
    rollback() {
      if (settled) return;
      settled = true;
      const errors = [];
      for (const entry of [...entries].reverse()) {
        try {
          removePath(entry.filePath);
          if (entry.phase === "staged" && exists(entry.backup)) {
            fs.renameSync(entry.backup, entry.filePath);
          }
        } catch (error) {
          errors.push(`${entry.filePath}: ${error.message}`);
        }
      }
      if (errors.length > 0) fail(errors.join("; "));
    },
    commit() {
      if (settled) return [];
      settled = true;
      const warnings = [];
      for (const entry of entries) {
        if (entry.phase !== "staged" || !entry.backup) continue;
        try {
          removePath(entry.backup);
        } catch (error) {
          warnings.push(`could not remove migration backup ${entry.backup}: ${error.message}`);
        }
      }
      return warnings;
    }
  };
}

function applyAction(transaction, action) {
  transaction.replace(action.filePath, () => {
    if (action.type !== "materialize-policy") return;
    fs.writeFileSync(action.filePath, action.content, { mode: action.mode });
    fs.chmodSync(action.filePath, action.mode);
  });
}

function applyProfile(transaction, profile) {
  if (profile.copyDestination) {
    transaction.replace(profile.destination, () => {
      fs.mkdirSync(path.dirname(profile.destination), { recursive: true });
      fs.writeFileSync(profile.destination, profile.content, { mode: profile.mode });
      fs.chmodSync(profile.destination, profile.mode);
    });
  }
  transaction.replace(profile.source, () => {});
}

function printPlan(plan, print) {
  for (const action of plan.actions) {
    const verb = action.type === "materialize-policy"
      ? "materialize legacy policy"
      : action.type === "remove-file"
        ? "retire legacy launcher"
        : "retire legacy link";
    print(`${verb}: ${action.filePath}`);
  }
  if (plan.profile) {
    const verb = plan.profile.copyDestination
      ? "move legacy tool profile"
      : "retire duplicate legacy tool profile";
    print(`${verb}: ${plan.profile.source} -> ${plan.profile.destination}`);
  }
}

export function migrate({
  env = process.env,
  repositoryRoot,
  print = message => process.stdout.write(`${message}\n`),
  dryRun = false
} = {}) {
  const plan = planMigration({ env, repositoryRoot });
  if (plan.blockers.length > 0) {
    fail(
      `Config Files migration aborted; no files were changed:\n`
      + plan.blockers.map(item => `- ${item}`).join("\n")
    );
  }
  if (plan.actions.length === 0 && !plan.profile) {
    print("No recognized legacy Config Files workflow artifacts found.");
    return plan;
  }

  print("Config Files legacy workflow retirement plan:");
  printPlan(plan, print);
  if (dryRun) {
    print("Dry run complete. No files were changed.");
    return plan;
  }

  const transaction = createTransaction();
  try {
    for (const action of plan.actions) applyAction(transaction, action);
    if (plan.profile) applyProfile(transaction, plan.profile);
  } catch (error) {
    try {
      transaction.rollback();
    } catch (rollbackError) {
      error.message += `; additionally failed to restore legacy artifacts: ${rollbackError.message}`;
    }
    throw error;
  }

  for (const warning of transaction.commit()) print(`warning: ${warning}`);
  print("Migrated legacy Config Files workflow artifacts.");
  return plan;
}

function migrationCommand(paths) {
  return `node ${path.join(paths.repositoryRoot, "scripts", "migrate-ai-workflow-to-agentgear.mjs")}`;
}

export function checkMigrationComplete({ env = process.env, repositoryRoot } = {}) {
  const plan = planMigration({ env, repositoryRoot });
  if (plan.blockers.length > 0) {
    fail(
      `Config Files AI config update is blocked:\n`
      + plan.blockers.map(item => `- ${item}`).join("\n")
    );
  }
  if (plan.actions.length > 0 || plan.profile) {
    fail(
      `legacy Config Files workflow artifacts require migration before updating AI config; run:\n`
      + `${migrationCommand(plan.paths)} --dry-run\n`
      + migrationCommand(plan.paths)
    );
  }
  return plan;
}

export function parseOptions(argumentsList) {
  const options = { check: false, dryRun: false, help: false };
  for (const argument of argumentsList) {
    if (argument === "--dry-run") options.dryRun = true;
    else if (argument === "--check") options.check = true;
    else if (argument === "--help" || argument === "-h") options.help = true;
    else fail(`Unknown option: ${argument}`);
  }
  if (options.check && options.dryRun) fail("--check cannot be combined with --dry-run");
  return options;
}

export const usage = `Retire Config Files-owned legacy AI workflow artifacts.

Usage:
  node scripts/migrate-ai-workflow-to-agentgear.mjs [--dry-run | --check]

The migration preflights every recognized link before changing anything.
It never installs, updates, or invokes Agentgear.
It rolls back Config Files changes if a local migration operation fails.
--check exits unsuccessfully when migration is required or local skills block it.
It never scans project directories.`;

function isMain(moduleUrl) {
  return Boolean(process.argv[1])
    && pathToFileURL(path.resolve(process.argv[1])).href === moduleUrl;
}

if (isMain(import.meta.url)) {
  try {
    const options = parseOptions(process.argv.slice(2));
    if (options.help) process.stdout.write(`${usage}\n`);
    else if (options.check) checkMigrationComplete();
    else migrate({ dryRun: options.dryRun });
  } catch (error) {
    process.stderr.write(`config-files migration: ${error.message}\n`);
    process.exitCode = 1;
  }
}
