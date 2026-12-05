"""Host-owned persistent GraphStore using only public contracts. / 仅依赖公开契约的宿主持久图存储。"""
from copy import deepcopy
from collections.abc import Callable
from contextlib import contextmanager
from typing import Any
import uuid
from axc_agent_engine.plugins.general.context.graph.host import GraphSearchResult


class PersistentGraphStore:
    def __init__(self, persist: Callable[[dict], None], state: dict | None = None) -> None:
        self.entities, self.relations = {}, {}
        self._persist = persist
        self._batch = 0
        for entity in (state or {}).get('entities', []):
            self.entities[entity['id']] = {**entity, 'aliases': set(entity.get('aliases', []))}
        for relation in (state or {}).get('relations', []):
            self.relations[relation['id']] = dict(relation)

    def dump(self) -> dict:
        return {
            'entities': [{**e, 'aliases': sorted(e['aliases'])} for e in self.entities.values()],
            'relations': [dict(r) for r in self.relations.values()],
        }

    @contextmanager
    def batch(self):
        """Publish once; a failed persistent write restores the previous view. / 一次提交，持久化失败恢复旧视图。"""
        outer = self._batch == 0
        before = deepcopy((self.entities, self.relations)) if outer else None
        self._batch += 1
        try:
            yield self
            if outer:
                self._persist(self.dump())
        except BaseException:
            if outer:
                self.entities, self.relations = before
            raise
        finally:
            self._batch -= 1

    def upsert_entity(self, name: str, entity_type: str = 'concept', aliases: list[str] | None = None,
                      **metadata: Any) -> dict[str, Any]:
        with self.batch():
            name = name.strip()
            if not name:
                raise ValueError('实体名称不能为空')
            entity = self._resolve_entity(name, entity_type, aliases or [])
            if entity:
                entity['mention_count'] += 1
                entity['aliases'].update(aliases or [])
                if entity_type and entity.get('type') == 'concept':
                    entity['type'] = entity_type
                entity['metadata'].update(metadata)
                entity_id = entity['id']
            else:
                entity_id = f'entity:{uuid.uuid4().hex[:12]}'
                self.entities[entity_id] = {
                    'id': entity_id, 'name': name, 'type': entity_type, 'aliases': set(aliases or []),
                    'mention_count': 1, 'metadata': dict(metadata),
                }
            return self._entity_dict(entity_id)

    def upsert_relation(self, source: str, target: str, relation_type: str = 'RELATED_TO', description: str = '',
                        source_memory_id: str = '', **metadata: Any) -> dict[str, Any]:
        if not source.strip() or not target.strip():
            raise ValueError('关系端点不能为空')
        with self.batch():
            source_entity = self.upsert_entity(source)
            target_entity = self.upsert_entity(target)
            for relation in self.relations.values():
                if (relation['source_id'], relation['target_id'], relation['relation_type']) == (
                        source_entity['id'], target_entity['id'], relation_type):
                    if len(description) > len(relation.get('description', '')):
                        relation['description'] = description
                    relation['confidence'] = min(float(relation.get('confidence', 0.8)) + 0.05, 1.0)
                    relation['metadata'].update(metadata)
                    return self._relation_dict(relation['id'])
            relation_id = f'relation:{uuid.uuid4().hex[:12]}'
            self.relations[relation_id] = {
                'id': relation_id, 'source_id': source_entity['id'], 'target_id': target_entity['id'],
                'relation_type': relation_type, 'description': description, 'confidence': 0.8,
                'source_memory_id': source_memory_id, 'metadata': dict(metadata),
            }
            return self._relation_dict(relation_id)

    def delete_entity(self, entity_id):
        if entity_id not in self.entities:
            return False
        with self.batch():
            del self.entities[entity_id]
            self.relations = {k: r for k, r in self.relations.items()
                              if entity_id not in (r['source_id'], r['target_id'])}
        return True

    def delete_relation(self, relation_id):
        if relation_id not in self.relations:
            return False
        with self.batch():
            del self.relations[relation_id]
        return True

    def entity_count(self):
        return len(self.entities)

    def relation_count(self):
        return len(self.relations)

    def get_entity(self, entity_id):
        return self._entity_dict(entity_id) if entity_id in self.entities else None

    def get_relation(self, relation_id):
        return self._relation_dict(relation_id) if relation_id in self.relations else None

    def find_entity(self, name, entity_type='concept', aliases=None):
        entity = self._resolve_entity(name, entity_type, aliases or [])
        return self.get_entity(entity['id']) if entity else None

    def list_entities(self, limit=100, offset=0):
        return [self.get_entity(i) for i in list(self.entities)[offset:offset + limit]]

    def list_relations(self, entity_id=None, limit=100, offset=0):
        ids = [i for i, r in self.relations.items()
               if entity_id is None or entity_id in (r['source_id'], r['target_id'])]
        return [self.get_relation(i) for i in ids[offset:offset + limit]]

    def _entity_dict(self, ident):
        entity = deepcopy(self.entities[ident])
        return {**entity, 'aliases': sorted(entity['aliases']),
                'description': entity['metadata'].get('description', '')}

    def _relation_dict(self, ident):
        relation = deepcopy(self.relations[ident])
        return {**relation, 'source_name': self.entities[relation['source_id']]['name'],
                'target_name': self.entities[relation['target_id']]['name']}

    def _resolve_entity(self, name, entity_type, aliases):
        normalize = lambda text: ' '.join(text.lower().split())
        names = {normalize(n) for n in [name, *aliases] if n}
        for entity in self.entities.values():
            if normalize(entity_type) not in ('concept', normalize(entity['type'])):
                continue
            if names & {normalize(n) for n in [entity['name'], *entity['aliases']]}:
                return entity
        return None

    def search(self, query, depth=1, limit=5):
        query = query.lower()
        scored = []
        for ident, entity in self.entities.items():
            text = ' '.join([entity['name'], entity['type'], *entity['aliases'], str(entity['metadata'])]).lower()
            score = (2 if query in entity['name'].lower() else 1 if query and query in text
                     else sum(0.3 for word in query.split() if word in text))
            if score:
                scored.append((score, ident))
        scored.sort(key=lambda item: item[0], reverse=True)
        return [GraphSearchResult(self.get_entity(ident), self._related(ident, depth)) for _, ident in scored[:limit]]

    def _related(self, ident, depth):
        visited, output, pending = set(), [], [(ident, depth)]
        while pending:
            current, remaining = pending.pop()
            if remaining <= 0 or current in visited:
                continue
            visited.add(current)
            for relation in self.list_relations(current, limit=10):
                output.append(relation)
                other = relation['target_id'] if relation['source_id'] == current else relation['source_id']
                pending.append((other, remaining - 1))
        return output
