'use strict';
/**
 * 服务端直连 SSH 远程推送执行器（支持 .pem 私钥免密 sudo 与密码登录，私钥用完即刻 shred 销毁）
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

function runRemotePairViaSsh({ host, port = 22, username = 'root', authType = 'key', privateKey = '', password = '', sudoPassword = '', pairCommand, onLog }) {
  return new Promise((resolve, reject) => {
    const cleanHost = String(host || '').trim();
    const cleanUser = String(username || 'root').trim();
    const cleanPort = String(Math.max(1, Math.min(65535, parseInt(port, 10) || 22)));
    if (!/^[A-Za-z0-9._:-]+$/.test(cleanHost) || !/^[A-Za-z0-9._-]+$/.test(cleanUser)) {
      return reject(new Error('SSH 主机地址或用户名格式不合法'));
    }

    let keyFile = '';
    const cleanupKey = () => {
      if (keyFile && fs.existsSync(keyFile)) {
        try { fs.writeFileSync(keyFile, '0'.repeat(4096)); fs.unlinkSync(keyFile); } catch {}
      }
    };

    const sshArgs = [
      '-p', cleanPort,
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ConnectTimeout=12',
      '-o', 'ServerAliveInterval=15',
    ];

    let cmdBin = 'ssh';
    let cmdArgs = [];
    const env = { ...process.env };

    if (authType === 'key') {
      if (!privateKey || !privateKey.includes('PRIVATE KEY')) {
        return reject(new Error('请粘贴完整的 PEM / OpenSSH 私钥内容'));
      }
      keyFile = path.join(os.tmpdir(), 'np-ssh-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.pem');
      fs.writeFileSync(keyFile, privateKey.trim() + '\n', { mode: 0o600 });
      sshArgs.push('-o', 'BatchMode=yes', '-i', keyFile);
      cmdArgs = [...sshArgs, `${cleanUser}@${cleanHost}`];
    } else {
      if (!password) return reject(new Error('请输入 SSH 登录密码，或直接使用上方「一行配对指令」在云网页终端粘贴执行'));
      cmdBin = 'sshpass';
      env.SSHPASS = String(password);
      cmdArgs = ['-e', 'ssh', ...sshArgs, `${cleanUser}@${cleanHost}`];
    }

    const remoteShell = cleanUser === 'root'
      ? pairCommand
      : sudoPassword
        ? `echo ${JSON.stringify(String(sudoPassword))} | sudo -S -p '' bash -c ${JSON.stringify(pairCommand)}`
        : `sudo -n bash -c ${JSON.stringify(pairCommand)}`;

    cmdArgs.push(remoteShell);

    const child = spawn(cmdBin, cmdArgs, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let errTail = '';

    child.stdout.on('data', (d) => {
      const line = d.toString('utf8').trim();
      if (line && onLog) onLog(line);
    });
    child.stderr.on('data', (d) => {
      const line = d.toString('utf8').trim();
      errTail = (errTail + '\n' + line).slice(-800);
      if (line && onLog) onLog('[ssh] ' + line);
    });
    child.on('error', (err) => {
      cleanupKey();
      if (err.code === 'ENOENT' && cmdBin === 'sshpass') {
        reject(new Error('当前总控机未安装 sshpass（apt install sshpass），请改用 .pem 私钥或直接复制「一行配对指令」到客户网页终端运行'));
      } else {
        reject(err);
      }
    });
    child.on('close', (code) => {
      cleanupKey();
      if (code === 0) resolve({ ok: true });
      else reject(new Error(`远程执行退出码 ${code}：${errTail.trim() || '连接或权限异常'}`));
    });
  });
}

module.exports = { runRemotePairViaSsh };
