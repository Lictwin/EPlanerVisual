
const { spawn } = require('child_process');

const processes = [];

function start(command, args, name) {
  const child = spawn(command, args, {
    shell: true,
    stdio: 'inherit'
  });

  processes.push(child);

  child.on('exit', (code) => {
    console.log(`${name} завершился с кодом ${code}`);

    if (code !== 0 && code !== null) {
      stopAll();
      process.exit(code);
    }
  });
}

function stopAll() {
  for (const child of processes) {
    if (!child.killed) {
      child.kill();
    }
  }
}

start('npm.cmd', ['run', 'dev', '--prefix', 'frontend'], 'Frontend');

start('npm.cmd', ['run', 'electron:dev'], 'Electron');

process.on('SIGINT', () => {
  stopAll();
  process.exit(0);
});

process.on('SIGTERM', () => {
  stopAll();
  process.exit(0);
});
