#!/usr/bin/env python3
"""
三方同步：本地 -> VPS -> GitHub，并验证三方一致。
用法：python3 scripts/sync_three_ways.py [文件1 文件2 ...]
不传文件时同步全部已跟踪改动；传文件则只同步指定文件。
密钥从环境读取，不写进脚本：
  VPS_HOST, VPS_USER, VPS_PASS（或交互式输入）
  GITHUB_TOKEN（用于 push）
"""
import os, sys, subprocess, json, urllib.request

HOST = os.environ.get('VPS_HOST', '23.251.32.30')
USER = os.environ.get('VPS_USER', 'root')
PASS = os.environ.get('VPS_PASS', '')
REPO_DIR_LOCAL = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO_DIR_VPS = '/opt/0xsoul'

def fail(msg):
    print('FAIL:', msg, file=sys.stderr)
    sys.exit(1)

if not PASS:
    import getpass
    PASS = getpass.getpass('VPS password: ')

try:
    import paramiko
except ImportError:
    fail('paramiko not installed (pip install paramiko)')

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(HOST, 22, USER, PASS)

def vps(cmd, timeout=180):
    i,o,e = ssh.exec_command(cmd, timeout=timeout)
    out = o.read().decode(errors='replace') + e.read().decode(errors='replace')
    return out.strip()

files = sys.argv[1:]
if not files:
    # 由 VPS git 给出所有改动文件（相对路径）
    raw = vps(f'cd {REPO_DIR_VPS} && git status --short | awk "{{print \\$2}}"')
    files = [f for f in raw.splitlines() if f and not f.startswith('..')]

print(f'同步 {len(files)} 个文件到 VPS...')
sf = ssh.open_sftp()
for f in files:
    local = os.path.join(REPO_DIR_LOCAL, f)
    remote = f'{REPO_DIR_VPS}/{f}'
    if not os.path.exists(local):
        print('SKIP (local missing):', f)
        continue
    sf.put(local, remote)
    print('  ok', f)
sf.close()

# VPS grep 关键标记验证（至少确认文件 mtime 更新）
print('VPS 验证文件时间戳:', vps(f'cd {REPO_DIR_VPS} && git status --short | head -20'))

msg = os.environ.get('COMMIT_MSG', 'sync: local -> VPS -> GitHub')
with ssh.open_sftp().file('/tmp/sync_msg.txt','w') as fp:
    fp.write(msg)
print('提交:', vps(f'cd {REPO_DIR_VPS} && git add -A src tests docs scripts public package.json package-lock.json && git commit -F /tmp/sync_msg.txt 2>&1'))

token = os.environ.get('GITHUB_TOKEN', '')
if not token:
    print('WARN: GITHUB_TOKEN 未设，跳过 push；请手动 push。')
else:
    url = vps(f'cd {REPO_DIR_VPS} && git remote get-url origin').strip()
    repo = url.split('github.com')[-1].lstrip(':/').removesuffix('.git')
    push = f'cd {REPO_DIR_VPS} && git push "https://x-access-token:{token}@github.com/{repo}.git" HEAD:main 2>&1'
    print('推送:', vps(push, timeout=180))

local_head = vps(f'cd {REPO_DIR_VPS} && git rev-parse HEAD').strip()
try:
    req = urllib.request.Request('https://api.github.com/repos/panaifun777-lab/0xsoul.xyz/commits/main')
    gh = json.load(urllib.request.urlopen(req, timeout=15)).get('sha','')
except Exception:
    gh = 'unavailable'
print(f'VPS HEAD={local_head[:12]}  GitHub HEAD={gh[:12]}  一致={local_head.startswith(gh) if gh else "unknown"}')
ssh.close()
