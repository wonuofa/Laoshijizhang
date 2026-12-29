#!/usr/bin/env python3
"""把 server/data/ 里的文件传到腾讯云 COS。

    export COS_SECRET_ID=...    COS_SECRET_KEY=...    （Windows 用 set）
    python server/upload.py
"""
import os
import sys

try:
    from qcloud_cos import CosConfig, CosS3Client
except ImportError:
    sys.exit('先装 SDK：python -m pip install cos-python-sdk-v5')

BUCKET = os.environ.get('COS_BUCKET', 'YOUR_BUCKET')
REGION = os.environ.get('COS_REGION', 'ap-beijing')
HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, 'data')

FILES = ['release.json', 'bundle.zip', 'app-latest.bin']


def main():
    # 先读 server/cos.env，再用环境变量（环境变量优先）
    envfile = os.path.join(HERE, 'cos.env')
    if os.path.exists(envfile):
        for line in open(envfile, encoding='utf-8'):
            line = line.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            k, v = line.split('=', 1)
            os.environ.setdefault(k.strip(), v.strip())

    sid = os.environ.get('COS_SECRET_ID')
    skey = os.environ.get('COS_SECRET_KEY')
    if not sid or not skey:
        sys.exit('缺 COS_SECRET_ID / COS_SECRET_KEY')

    client = CosS3Client(CosConfig(Region=REGION, SecretId=sid, SecretKey=skey, Scheme='https'))

    for name in FILES:
        path = os.path.join(DATA, name)
        if not os.path.exists(path):
            print('跳过（不存在）:', name)
            continue
        size = os.path.getsize(path)
        print('上传 %-18s %8.1f KB ...' % (name, size / 1024), end='', flush=True)
        with open(path, 'rb') as f:
            client.put_object(Bucket=BUCKET, Body=f, Key=name, EnableMD5=False)
        client.put_object_acl(Bucket=BUCKET, Key=name, ACL='public-read')
        print(' ok')

    base = 'https://%s.cos.%s.myqcloud.com' % (BUCKET, REGION)
    print()
    print('清单：', base + '/release.json')
    print('安装包：', base + '/app-latest.apk')


if __name__ == '__main__':
    main()
