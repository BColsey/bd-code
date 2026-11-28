#!/usr/bin/env python3
"""Manage BD Code's Docker runners on this machine, after the GORX pool's design.

Everything comes from compose.json beside this file, so one script serves every machine.
Registration tokens travel on standard input only and are never printed.
"""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parent
COMPOSE_FILE = ROOT / 'compose.json'
COMPOSE = ['docker', 'compose', '-f', str(COMPOSE_FILE)]
STATE = Path.home() / '.migration' / 'runners-bdcode'
REQUIRED_LABELS = {'bdcode', 'bdcode-linux'}
ENTRYPOINT = '/usr/local/bin/bdcode-runner'
os.umask(0o077)


def compose():
    return json.loads(COMPOSE_FILE.read_text())


def services():
    return compose()['services']


def volume_name(key):
    """The name docker compose gives a volume: its own, or the project's prefix and its key."""
    declared = compose().get('volumes', {}).get(key, {})
    return declared.get('name') or f"{compose()['name']}_{key}"


def run(args, **kwargs):
    return subprocess.run(args, cwd=ROOT, check=True, **kwargs)


def docker_json(*args):
    return json.loads(subprocess.check_output(['docker', *args], cwd=ROOT))


def save(name, value):
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    (STATE / name).write_text(json.dumps(value, indent=2) + '\n')


def memory_bytes(limit):
    units = {'k': 1024, 'm': 1024 ** 2, 'g': 1024 ** 3}
    return int(limit[:-1]) * units[limit[-1].lower()] if limit[-1].lower() in units else int(limit)


def register():
    token = sys.stdin.readline().strip()
    if not token or any(ch.isspace() for ch in token):
        raise SystemExit('Supply the short-lived repository registration token on standard input')
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    for service, spec in services().items():
        name = spec['container_name']
        with (STATE / f'{name}-registration.log').open('ab') as log:
            result = subprocess.run([*COMPOSE, 'run', '--rm', '--no-deps', '-T', service, 'register'],
                                    cwd=ROOT, input=(token + '\n').encode(), stdout=log, stderr=subprocess.STDOUT)
        if result.returncode:
            raise SystemExit(f'Registration failed for {name}; inspect its private registration log')
        print('Registered and checked:', name, flush=True)
    save('registration.json', {'repository': spec['environment']['RUNNER_URL'],
                              'runners': [s['container_name'] for s in services().values()],
                              'registered_at': datetime.now(timezone.utc).isoformat()})


def verify():
    report = []
    for service, spec in services().items():
        name = spec['container_name']
        c, = docker_json('inspect', name)
        assert c['State']['Running'], name + ': not running'
        hc = c['HostConfig']
        assert hc['NanoCpus'] == int(spec['cpus'] * 1_000_000_000), name + ': cpu limit differs'
        assert hc['Memory'] == hc['MemorySwap'] == memory_bytes(spec['mem_limit']), name + ': memory limit differs'
        assert not hc['Privileged'] and 'ALL' in hc['CapDrop'], name + ': capabilities not dropped'
        assert 'no-new-privileges:true' in hc['SecurityOpt'], name + ': no-new-privileges missing'
        assert hc['NetworkMode'] != 'host' and not hc['PortBindings'], name + ': host network or ports'
        assert c['Config']['User'] == spec['user'], name + ': user differs'
        assert len(c['Mounts']) == 1 and c['Mounts'][0]['Type'] == 'volume', name + ': mounts differ'
        assert c['Mounts'][0]['Destination'] == '/home/runner', name + ': home is not a volume'
        expected_volume = volume_name(spec['volumes'][0].split(':')[0])
        assert c['Mounts'][0]['Name'] == expected_volume, name + ': home volume name differs'
        env = dict(v.split('=', 1) for v in c['Config']['Env'])
        assert env['RUNNER_URL'] == spec['environment']['RUNNER_URL'], name + ': repository differs'
        assert env['RUNNER_NAME'] == name, name + ': name differs'
        assert REQUIRED_LABELS | {name} <= set(env['RUNNER_LABELS'].split(',')), name + ': labels differ'
        assert not any('TOKEN' in k or 'PASSWORD' in k for k in env), name + ': a credential in the environment'
        run(['docker', 'exec', name, ENTRYPOINT, 'identity'], stdout=subprocess.DEVNULL)
        for attempt in range(45):
            logs = subprocess.check_output(['docker', 'logs', '--since', c['State']['StartedAt'], name],
                                           stderr=subprocess.STDOUT, text=True)
            if 'Listening for Jobs' in logs:
                break
            time.sleep(2)
        else:
            raise SystemExit(name + ': no GitHub Listening for Jobs confirmation after startup')
        report.append({'name': name, 'repository': env['RUNNER_URL'], 'labels': env['RUNNER_LABELS'],
                       'registered_identity_verified': True, 'github_listening_for_jobs': True,
                       'cpu_limit': spec['cpus'], 'memory': spec['mem_limit'],
                       'separate_home_volume': True, 'host_mounts': False, 'privileged': False,
                       'workflow_job_started': 'Running job:' in logs,
                       'successful_job_observed': 'completed with result: Succeeded' in logs})
        print('Verified online and isolated:', name, flush=True)
    save('verification.json', {'verified': True, 'runner_count': len(report), 'runners': report,
                               'verified_at': datetime.now(timezone.utc).isoformat()})


def main():
    command = sys.argv[1] if len(sys.argv) > 1 else 'status'
    if command == 'register':
        register()
    elif command == 'build':
        run(['docker', 'compose', '-f', str(COMPOSE_FILE), 'build'])
    elif command == 'start':
        run([*COMPOSE, 'up', '-d', '--no-build'])
        verify()
    elif command == 'verify':
        verify()
    elif command == 'stop':
        run([*COMPOSE, 'stop', '-t', '120'])
    elif command == 'status':
        run([*COMPOSE, 'ps', '-a'])
    else:
        raise SystemExit('Usage: manage.py register|build|start|verify|stop|status')


if __name__ == '__main__':
    main()
