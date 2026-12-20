'use strict';

// TruckShield Wokwi board auto-start helper (local, narrowly scoped).
//
// Active ONLY when all of these hold:
//   - the window has exactly one folder: <repo>/wokwi/{truck-unit,car-receiver-a,car-receiver-b} with wokwi.toml
//   - <repo>/scripts/wokwi-autostart.mjs exists (a TruckShield checkout)
//   - this VS Code instance is THIS board's dedicated TruckShield instance, as named (--user-data-dir) in
//     <repo>/.run/wokwi-instance.json. Those instances are launched with Chromium background/occlusion
//     throttling disabled, so the simulated ESP32 keeps real time when the browser covers it (one instance per
//     board, so each simulator gets its own renderer process). In any other VS Code instance (e.g. the user's
//     normal one) the helper stays dormant: it never starts a simulator there.
//
// It reports state to <repo>/.run/wokwi-board/<id>.json (including the extension-host PID, which owns the
// Wokwi gateway socket, so the broker can refuse duplicate/stale board copies) and executes start requests
// from <repo>/.run/wokwi-board-triggers/<id>.json by invoking the official Wokwi command wokwi-vscode.start.
// It never bypasses Workspace Trust: an untrusted window reports awaiting-trust and waits.

const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const BOARD_FOLDERS = {
  'truck-unit': 'TRUCK-01',
  'car-receiver-a': 'CAR-A',
  'car-receiver-b': 'CAR-B',
};
const TRIGGER_MAX_AGE_MS = 5 * 60 * 1000;

let activeCleanup = null;

function realpathSafe(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function writeJsonAtomic(filePath, obj) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, filePath);
  } catch {
    // best effort
  }
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveScopedBoard() {
  const folders = vscode.workspace.workspaceFolders;
  if (!Array.isArray(folders) || folders.length !== 1) return null;
  const folderPath = realpathSafe(folders[0].uri.fsPath);
  const folderName = path.basename(folderPath);
  const deviceId = BOARD_FOLDERS[folderName];
  if (!deviceId) return null;
  const wokwiDir = path.dirname(folderPath);
  if (path.basename(wokwiDir) !== 'wokwi') return null;
  const repoRoot = path.dirname(wokwiDir);
  if (
    !fs.existsSync(path.join(folderPath, 'wokwi.toml')) ||
    !fs.existsSync(path.join(repoRoot, 'scripts', 'wokwi-autostart.mjs'))
  ) {
    return null;
  }
  return { deviceId, folderName, folderPath, repoRoot };
}

// <userDataDir>/User/globalStorage/<extension id>  ->  <userDataDir>
function userDataDirOf(context) {
  try {
    return realpathSafe(path.resolve(context.globalStorageUri.fsPath, '..', '..', '..'));
  } catch {
    return null;
  }
}

async function waitForWokwiCommand(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const ext = vscode.extensions.getExtension('wokwi.wokwi-vscode');
  if (!ext) {
    throw new Error('Official Wokwi Simulator extension (wokwi.wokwi-vscode) is not installed.');
  }
  if (!ext.isActive) {
    try {
      await Promise.race([ext.activate(), sleep(8000)]);
    } catch {
      // activation may complete when command is invoked
    }
  }
  while (Date.now() < deadline) {
    const cmds = await vscode.commands.getCommands(true);
    if (cmds.includes('wokwi-vscode.start')) return true;
    await sleep(250);
  }
  throw new Error('Wokwi command wokwi-vscode.start did not register within timeout.');
}

function activate(context) {
  const board = resolveScopedBoard();
  if (!board) return; // strictly scoped: nothing in unrelated windows
  const { repoRoot } = board;

  const instance = readJsonSafe(path.join(repoRoot, '.run', 'wokwi-instance.json'));
  const myUserDataDir = userDataDirOf(context);
  const expected = instance && instance.boards && instance.boards[board.deviceId] && instance.boards[board.deviceId].userDataDir;
  if (!expected || !myUserDataDir || realpathSafe(expected) !== myUserDataDir) {
    // Not the dedicated TruckShield board instance: stay dormant (no simulator start, no state, no triggers).
    return;
  }

  const stateFile = path.join(repoRoot, '.run', 'wokwi-board', `${board.deviceId}.json`);
  const triggerFile = path.join(repoRoot, '.run', 'wokwi-board-triggers', `${board.deviceId}.json`);

  const status = {
    deviceId: board.deviceId,
    folderName: board.folderName,
    folderPath: board.folderPath,
    pid: process.pid,
    userDataDir: myUserDataDir,
    helperVersion: context.extension?.packageJSON?.version ?? null,
    trusted: vscode.workspace.isTrusted,
    state: vscode.workspace.isTrusted ? 'loaded' : 'awaiting-trust',
    lastTriggerNonce: null,
    startCount: 0,
    startedAt: Date.now(),
    lastCommandAt: null,
    updatedAt: Date.now(),
    error: null,
  };

  let inFlight = false;
  let lastHandledNonce = null;

  function persist() {
    status.trusted = vscode.workspace.isTrusted;
    status.updatedAt = Date.now();
    writeJsonAtomic(stateFile, status);
  }

  async function runStart(nonce, reason) {
    if (!vscode.workspace.isTrusted) {
      status.state = 'awaiting-trust';
      status.error = null;
      persist();
      return false;
    }
    if (inFlight) return false;
    inFlight = true;
    lastHandledNonce = nonce || lastHandledNonce;
    try {
      status.state = 'starting';
      status.error = null;
      persist();

      await waitForWokwiCommand(15000);
      await vscode.commands.executeCommand('wokwi-vscode.start');
      await sleep(300);

      status.lastTriggerNonce = lastHandledNonce;
      status.startCount += 1;
      status.lastCommandAt = Date.now();
      status.state = 'started';
      status.error = null;
      status.lastReason = reason;
      persist();
      return true;
    } catch (err) {
      status.state = 'error';
      status.error = err instanceof Error ? err.message : String(err);
      persist();
      return false;
    } finally {
      inFlight = false;
    }
  }

  function checkTrigger() {
    const trig = readJsonSafe(triggerFile);
    if (!trig || !trig.nonce) return;
    if (trig.nonce === lastHandledNonce) return;
    if (trig.action !== 'start' && trig.action !== 'restart') return;
    // a window restored later by VS Code must not act on an old request
    if (Date.now() - Number(trig.requestedAt || 0) > TRIGGER_MAX_AGE_MS) return;

    if (!vscode.workspace.isTrusted) {
      status.state = 'awaiting-trust';
      status.pendingNonce = trig.nonce;
      persist();
      return;
    }
    status.pendingNonce = null;
    void runStart(trig.nonce, trig.reason || 'trigger');
  }

  persist();

  const trustSub = vscode.workspace.onDidGrantWorkspaceTrust(() => {
    status.trusted = true;
    status.state = 'loaded';
    status.error = null;
    persist();
    checkTrigger();
  });

  const cmdSub = vscode.commands.registerCommand('truckshield-wokwi.startBoard', () => {
    void runStart(`manual-${Date.now()}`, 'manual-command');
  });

  const pollTimer = setInterval(checkTrigger, 400);
  const heartbeatTimer = setInterval(persist, 2000);

  checkTrigger();

  const cleanup = () => {
    clearInterval(pollTimer);
    clearInterval(heartbeatTimer);
    const cur = readJsonSafe(stateFile);
    if (cur && cur.pid === process.pid) {
      try {
        fs.unlinkSync(stateFile);
      } catch {
        // ignore
      }
    }
  };

  activeCleanup = cleanup;
  context.subscriptions.push(trustSub, cmdSub, { dispose: cleanup });
}

function deactivate() {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
}

module.exports = { activate, deactivate };
