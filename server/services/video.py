"""Video work mode: the host-owned project store shared by the editor UI and Agents.
The engine owns project, revision and edit-transaction semantics (``video_project`` / ``video_editing``); the host owns
the database file, the project index, transport and change notification. UI and Agent edits both go through the same
``video.project_editing.v1`` service, so there is one persisted state and one shared undo history.
视频工作模式：宿主持有的项目存储，编辑器界面与 Agent 共用。项目、版本、编辑事务语义归引擎；数据库文件、项目索引、
通信与变更通知归宿主。界面和 Agent 都经同一编辑服务提交，只有一份持久状态和一条共享撤销历史。"""
from __future__ import annotations
import asyncio
from axc_agent_engine.plugins.video.video_project.host import (
    EditCommand, EditReceipt, EditState, Project, Revision, SQLiteProjectStore, editing_protocol,
    project_editing_plugin, project_plugin)
from .common import Collection, now, uid

# Plugins of the video work mode. The engine marks them non-forkable (the shared project lives outside the
# conversation), so chat agents that rely on forking do not load them. / 视频模式插件；引擎声明其会话不可分叉，
# 依赖分叉的对话 Agent 不装载。
PLUGINS = ('video_editing',)


class Projects:
    """``ProjectPort`` that opens the SQLite store on first use. The store's connection is bound to the thread that
    opens it, and the host is constructed before its event loop runs; the first call happens on the serving loop.
    首次使用时才打开的项目端口：SQLite 连接绑定打开它的线程，而宿主在事件循环之前构造，首次调用发生在服务循环上。"""

    def __init__(self, path):
        self.path, self._store = path, None

    @property
    def store(self) -> SQLiteProjectStore:
        if self._store is None:
            self._store = SQLiteProjectStore(self.path)
        return self._store

    def read(self, project_id: str, revision: int | None = None) -> Revision:
        return self.store.read(project_id, revision)

    def save(self, project: Project, expected_revision: int) -> Revision:
        return self.store.save(project, expected_revision)

    def history(self, project_id: str) -> tuple[int, ...]:
        return self.store.history(project_id)

    def restore(self, project_id: str, revision: int, expected_revision: int) -> Revision:
        return self.store.restore(project_id, revision, expected_revision)

    def close(self) -> None:
        if self._store is not None:
            self._store.close()


class NotifyingEditing:
    """``ProjectEditingPort`` over the store that tells listeners about every committed receipt, whoever sent it.
    A replayed command returns its original receipt and is announced again; clients apply a receipt only when their
    local revision equals its base revision. / 编辑服务包装：任何来源提交的回执都通知订阅者。重放命令返回原回执并再次
    通知；客户端只在本地版本等于回执 base_revision 时增量应用。"""

    def __init__(self, projects: Projects, notify):
        self.projects, self.notify = projects, notify

    def edit(self, command: EditCommand) -> EditReceipt:
        receipt = self.projects.store.edit(command)
        self.notify(receipt)
        return receipt

    def edit_state(self, project_id: str) -> EditState:
        return self.projects.store.edit_state(project_id)

    def edit_history(self, project_id: str, after_revision: int = 0, limit: int = 100) -> tuple[EditReceipt, ...]:
        return self.projects.store.edit_history(project_id, after_revision, limit)


class VideoProjects:
    def __init__(self, db, data):
        folder = data / 'video'
        folder.mkdir(parents=True, exist_ok=True)
        self.projects = Projects(folder / 'projects.db')
        self.index = Collection(db, 'video_project', '视频项目')
        self.listeners: dict[str, set[asyncio.Queue]] = {}
        self.editing = NotifyingEditing(self.projects, self._notify)

    def runtime_plugins(self) -> tuple:
        """Engine runtime services for every Agent of this host. / 交给引擎的运行时服务。"""
        return project_plugin(self.projects), project_editing_plugin(self.editing)

    def _notify(self, receipt: EditReceipt) -> None:
        event = receipt.model_dump(mode='json', by_alias=True)
        for queue in self.listeners.get(receipt.project_id, ()):
            queue.put_nowait(event)

    @staticmethod
    def protocol() -> dict:
        return editing_protocol()

    def list(self) -> list[dict]:
        return sorted(self.index.all(), key=lambda row: row['createdAt'], reverse=True)

    def create(self, title: str) -> dict:
        """First save is ``save(project, 0)``; every later change is an edit command. / 首次保存，之后一律走编辑命令。"""
        ident = uid()
        self.projects.save(Project(id=ident, title=title), 0)
        return self.index.put({'id': ident, 'title': title, 'createdAt': now()})

    def state(self, ident: str) -> dict:
        self.index.get(ident)
        return self.editing.edit_state(ident).model_dump(mode='json', by_alias=True)

    def history(self, ident: str, after_revision: int, limit: int) -> list[dict]:
        self.index.get(ident)
        return [r.model_dump(mode='json', by_alias=True) for r in self.editing.edit_history(ident,
                                                                                            after_revision, limit)]

    def edit(self, ident: str, command: dict) -> dict:
        self.index.get(ident)
        parsed = EditCommand.model_validate(command)
        if parsed.project_id != ident:
            raise ValueError('命令的 project_id 与目标项目不一致')
        return self.editing.edit(parsed).model_dump(mode='json', by_alias=True)

    def subscribe(self, ident: str) -> asyncio.Queue:
        self.index.get(ident)
        queue = asyncio.Queue()
        self.listeners.setdefault(ident, set()).add(queue)
        return queue

    def unsubscribe(self, ident: str, queue: asyncio.Queue) -> None:
        listeners = self.listeners.get(ident)
        listeners.discard(queue)
        if not listeners:
            self.listeners.pop(ident, None)

    def close(self) -> None:
        """Call after the engine host is closed; Agents borrow the store. / 引擎关闭后再关闭，Agent 借用该存储。"""
        self.projects.close()
