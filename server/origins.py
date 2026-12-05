"""Trusted local UI origins, including the development proxy. / 可信本机页面来源，包含开发代理。"""
ALLOWED_ORIGINS = frozenset(f'http://{host}:{port}' for host in ('127.0.0.1', 'localhost')
                            for port in (5173, 4173, 8765))
