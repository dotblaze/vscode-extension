'use strict';

const { spawn } = require('node:child_process');
const readline = require('node:readline');

class CSharpClient {
  constructor(server, cwd, log) {
    this.pending = new Map();
    this.nextId = 0;
    this.child = spawn('dotnet', [server], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stderr.on('data', data => log(data.toString()));
    this.lines = readline.createInterface({ input: this.child.stdout });
    this.lines.on('line', line => {
      let response;
      try { response = JSON.parse(line); } catch { log(line); return; }
      const request = this.pending.get(response.id);
      if (request) response.error ? request.reject(new Error(response.error)) : request.resolve(response.items);
    });
    this.child.on('error', error => this.fail(error));
    this.child.stdin.on('error', error => this.fail(error));
    this.child.on('exit', code => this.fail(new Error(`C# service exited (${code}). Install the .NET 10 SDK and restore your project.`)));
  }

  fail(error) {
    this.error = error;
    for (const request of [...this.pending.values()]) request.reject(error);
  }

  request(payload, token) {
    if (this.error) return Promise.reject(this.error);
    if (token.isCancellationRequested) return Promise.resolve([]);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      let cancellation;
      const finish = (callback, value) => {
        clearTimeout(timer);
        cancellation?.dispose();
        this.pending.delete(id);
        callback(value);
      };
      const timer = setTimeout(() => {
        this.dispose();
      }, 60000);
      this.pending.set(id, { resolve: value => finish(resolve, value), reject: error => finish(reject, error) });
      cancellation = token.onCancellationRequested(() => finish(resolve, []));
      this.child.stdin.write(JSON.stringify({ ...payload, id }) + '\n', error => {
        if (error) this.pending.get(id)?.reject(error);
      });
    });
  }

  dispose() {
    this.fail(new Error('C# service stopped or timed out.'));
    this.lines.close();
    this.child.kill();
  }
}

module.exports = { CSharpClient };
