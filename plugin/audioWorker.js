// A single long-running PowerShell process that serves AudioControl.ps1
// commands over stdin/stdout, so the C# code is compiled once instead of on
// every call. One JSON object per line in each direction.
const { spawn } = require('child_process');
const readline = require('readline');

const REQUEST_TIMEOUT = 15000;
const RESTART_DELAY_MIN = 1000;
const RESTART_DELAY_MAX = 30000;

class AudioWorker {
    constructor(scriptPath, log) {
        this.scriptPath = scriptPath;
        this.log = log;
        this.proc = null;
        this.nextId = 1;
        this.pending = new Map();   // id -> { resolve, reject, timer }
        this.restartDelay = RESTART_DELAY_MIN;
        this.restartTimer = null;
        this.stopped = false;
    }

    start() {
        // While a restart is pending, wait for it rather than respawning on
        // every call (keeps the backoff if the worker keeps crashing).
        if (this.proc || this.stopped || this.restartTimer) return;

        this.log.info('AudioWorker: starting PowerShell worker');
        const proc = spawn('powershell', [
            '-NoProfile', '-NonInteractive',
            '-ExecutionPolicy', 'Bypass',
            '-File', this.scriptPath,
            '-Command', 'serve'
        ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        this.proc = proc;

        proc.stdout.setEncoding('utf8');
        readline.createInterface({ input: proc.stdout }).on('line', (line) => this._onLine(line));

        proc.stderr.setEncoding('utf8');
        proc.stderr.on('data', (data) => this.log.error(`AudioWorker stderr: ${data}`));

        proc.on('error', (err) => this.log.error(`AudioWorker spawn error: ${err}`));
        proc.on('exit', (code, signal) => {
            if (this.stopped) {
                this.log.info('AudioWorker stopped');
                return;
            }
            this.log.error(`AudioWorker exited (code ${code}, signal ${signal})`);
            if (this.proc === proc) this.proc = null;
            this._rejectAll(new Error('AudioWorker exited'));
            this._scheduleRestart();
        });
    }

    stop() {
        this.stopped = true;
        clearTimeout(this.restartTimer);
        if (this.proc) {
            this.proc.stdin.end();   // the worker exits when stdin closes
            this.proc = null;
        }
        this._rejectAll(new Error('AudioWorker stopped'));
    }

    // Send a command; resolves with the command's result.
    call(cmd, args = {}) {
        this.start();
        const proc = this.proc;
        if (!proc) return Promise.reject(new Error('AudioWorker not running'));

        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`AudioWorker timeout: ${cmd}`));
            }, REQUEST_TIMEOUT);
            this.pending.set(id, { resolve, reject, timer });
            proc.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n');
        });
    }

    _onLine(line) {
        let msg;
        try {
            msg = JSON.parse(line);
        } catch (e) {
            this.log.error(`AudioWorker: bad line: ${line.slice(0, 200)}`);
            return;
        }

        if (msg.id === 0) {
            // "ready" handshake: the worker compiled and is serving.
            this.log.info('AudioWorker: ready');
            this.restartDelay = RESTART_DELAY_MIN;
            return;
        }

        const entry = this.pending.get(msg.id);
        if (!entry) return;   // timed out already
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error || 'AudioWorker error'));
    }

    _rejectAll(err) {
        for (const { reject, timer } of this.pending.values()) {
            clearTimeout(timer);
            reject(err);
        }
        this.pending.clear();
    }

    _scheduleRestart() {
        if (this.stopped || this.restartTimer) return;
        const delay = this.restartDelay;
        this.restartDelay = Math.min(this.restartDelay * 2, RESTART_DELAY_MAX);
        this.log.info(`AudioWorker: restarting in ${delay} ms`);
        this.restartTimer = setTimeout(() => {
            this.restartTimer = null;
            this.start();
        }, delay);
    }
}

module.exports = { AudioWorker };
