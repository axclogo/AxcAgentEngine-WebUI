"""Offline, explicit metadata migration with a SQLite backup. / 停服后显式迁移元数据并备份 SQLite。"""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3


def migrate(path):
    path = Path(path).resolve(strict=True)
    backup = path.with_name(path.name + '.knowledge-' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ') + '.bak')
    with sqlite3.connect(path) as db:
        with sqlite3.connect(backup) as copy:
            db.backup(copy)
        changes = []
        for bucket, key, raw in db.execute("SELECT bucket,key,value FROM records WHERE bucket IN ('knowledge','agent')"):
            row = json.loads(raw)
            if bucket == 'knowledge' and 'mode' not in row:
                row['mode'] = 'External-Embedding' if row['embeddingModel'] else 'WenSuo-BGE'
            elif bucket == 'agent' and 'knowledge' in row['plugins']:
                del row['plugins']['knowledge']
            else:
                continue
            row['updatedAt'] = datetime.now(timezone.utc).isoformat()
            changes.append((json.dumps(row, ensure_ascii=False), bucket, key))
        db.executemany('UPDATE records SET value=? WHERE bucket=? AND key=?', changes)
    return backup, len(changes)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='停服后迁移知识库双模式；先创建备份，不创建或伪造向量。')
    parser.add_argument('database', type=Path)
    args = parser.parse_args()
    backup, count = migrate(args.database)
    print(f'已迁移 {count} 条记录；备份：{backup}。首次装配将使用真实模型重建索引。')
