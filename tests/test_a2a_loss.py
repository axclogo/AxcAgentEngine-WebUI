"""Loss probes compare observed boundaries against independent fixtures. / 损失探针以独立基准比较实际边界。"""

import base64
import json

from axc_agent_engine.tasks.tool_context import PERSISTENT_TOOL_RESULTS_PREFIX

import pytest
from pydantic import ValidationError
from axc_agent_engine.tasks import TaskContract
from axc_agent_engine.tasks.contracts import TaskLease
from axc_agent_engine.tasks.artifacts import artifact_reference
from server.routers.tasks import RootBody
from server.services.resources import HostService
from scripts.a2a_loss.run import agents, payload, run_case
from scripts.a2a_loss.sample import BASELINE, FIXTURE, heldout
from scripts.a2a_loss.score import evaluate, metrics, dependency_fields, model_calls
from scripts.a2a_loss.scripted import ScriptedModel, context, tool_records
from scripts.a2a_loss.trace import Trace


def test_gold_quotes_and_heldout_oracle():
    lines = (FIXTURE / "request.txt").read_text().splitlines()
    assert len(BASELINE) == 14 and len({r["id"] for r in BASELINE}) == 14
    for requirement in BASELINE:
        assert lines[requirement["line"] - 1] == requirement["quote"]
        assert requirement["weight"] > 0 and requirement["tasks"] and requirement["verification"]
    correct = "def charge(weight_units, remote, island, coupon):\n return 199+25*weight_units+299*remote+200*island-100*coupon"
    assert all(r["passed"] for r in heldout(correct, 1))
    assert not all(r["passed"] for r in heldout(correct.replace("200*island", "499*island"), 1))
    assert not all(r["passed"] for r in heldout(correct.replace("-100*coupon", "-80*coupon"), 1))


@pytest.mark.asyncio
@pytest.mark.parametrize("scenario", ["normal", "compression", "partial", "restart_revision"])
async def test_actual_host_loss_trace(tmp_path, scenario):
    trace = await run_case("protocol", scenario, tmp_path)
    score = evaluate(trace)
    assert score["transport_altered"] == 0
    assert score["transport_missing"] == 0
    if scenario == "compression":
        coder = next(r for r in trace["records"] if r["contract"]["agent_name"] == "coder")
        last = model_calls(trace, coder)[-1]
        refs = [r for r in tool_records(last["body"]["messages"]) if "artifact_id" in r]
        assert refs, "Engine compression lost publish_task_artifact reference before the next execution request"
    assert any(row["path"].endswith(".verifications") and row["state"] == "preserved" for row in score["transport"])
    if scenario == "normal":
        assert_dependency_projection_checks(trace)
    if scenario != "partial":
        assert score["necessary_information"]["weighted_loss"] == 0
        assert score["necessary_information"]["unknown_count"] == 0
        assert score["final_unmet"]["loss_count"] == 0
    else:
        assert next(r for r in trace["records"] if r["contract"]["agent_name"] == "lead")["status"] == "blocked"
        assert score["necessary_information"]["unknown_count"] >= 13
    if scenario == "restart_revision":
        assert trace["same_key_task_id"] == trace["root_id"]
        assert len(trace["records"]) == 8
        assert all(not r["current"] for r in trace["records"] if r["contract"]["requirements"][0]["revision"] == 1)


def assert_dependency_projection_checks(trace):
    records = {r["contract"]["task_id"]: r for r in trace["records"]}
    auditor = next(r for r in trace["records"] if r["contract"]["agent_name"] == "auditor")
    call = model_calls(trace, auditor)[0]
    body = context(call["body"]["messages"])
    assert body["protocol"]["candidate_schema"]["properties"]["artifacts"]["items"]["$ref"].endswith("ArtifactRef")
    assert all(row["state"] == "preserved" for row in dependency_fields(body, call, records))
    body["dependencies"][0]["status"] = "done"
    del body["dependencies"][0]["verifications"]
    altered = dependency_fields(body, call, records)
    assert any(row["path"].endswith(".status") and row["state"] == "altered" for row in altered)
    assert any(row["path"].endswith(".verifications") and row["state"] == "missing" for row in altered)
    body["dependencies"] = []
    assert all(row["state"] == "missing" for row in dependency_fields(body, call, records))


def test_unknown_is_visible_and_scoring_detects_mutation():
    result = metrics([{"state": "unknown", "weight": 5}, {"state": "altered", "weight": 3}])
    assert result["unknown_ratio"] == 0.5 and result["weighted_loss_rate"] == 3 / 8
    assert result["weighted_upper_bound"] == 1
    trace = {
        "calls": [{"index": 0, "task_id": "child"}],
        "responses": [{"request_index": 0, "chunks": [{"content_delta": '{"output":{"decisions":{"R06":499}}}'}]}],
    }
    from scripts.a2a_loss.score import candidates, semantic_cell

    output = candidates(trace)["child"]["output"]
    output["coverage"] = [{"id": "R06", "status": "done", "evidence": "extra 499"}]
    assert semantic_cell(BASELINE[5], output, "coder", 1)[0] == "altered"


@pytest.mark.asyncio
async def test_input_attachment_boundary_is_explicit(tmp_path):
    trace = Trace()
    host = HostService(tmp_path, ScriptedModel(trace), seed=False)
    agents(host, False)
    try:
        created = await host.project_tasks.create(payload("attachment-probe"))
        raw = (FIXTURE / "island-note.txt").read_bytes()
        lease = TaskLease(
            scope_id="local-project",
            task_id="fixture-input",
            attempt_id="fixture-attempt",
            worker_id="fixture-host",
            fence=1,
        )
        ref = artifact_reference(lease, raw, "text/plain")
        await host.project_tasks.resources.artifacts.put(ref, raw)
        with pytest.raises(ValidationError, match="Extra inputs"):
            RootBody.model_validate(
                {**payload("attachment-api").model_dump(mode="json"), "inputs": [ref.model_dump(mode="json")]}
            )
        contract = TaskContract.model_validate_json(json.dumps(created["contract"]))
        contract = contract.model_copy(update={"task_id": "attachment-host", "agent_name": "auditor", "inputs": (ref,)})
        await host.engine.tasks.submit(contract, "attachment-host")
        await host.engine.tasks.execute("attachment-host")
        actual = context(trace.calls[0]["body"]["messages"])["inputs"][0]
        assert actual["reference"] == ref.model_dump(mode="json")
        assert base64.b64decode(actual["base64"]) == raw
    finally:
        await host.close()


def test_compressed_durable_carrier_is_not_mistaken_for_loss():
    record = {"contract": {"task_id": "child"}, "status": "failed", "reason": "negation NOT optional"}
    message = {"role": "system", "content": PERSISTENT_TOOL_RESULTS_PREFIX + "- wait_task: " + json.dumps(record) + "\n[附件：json:x]"}
    assert tool_records([message]) == [record]


def test_host_preserves_explicit_model_thinking_disable():
    from server.models import openai_client

    client = openai_client("https://unused.invalid", "test-secret", "model", thinking="never")
    body = client._build_payload([{"role": "user", "content": "synthetic"}])
    assert body["thinking"] == {"type": "disabled"}
    assert "test-secret" not in json.dumps(body)


@pytest.mark.asyncio
async def test_stream_error_keeps_provider_reason_instead_of_response_not_read():
    import httpx
    from axc_agent_engine.core.errors import ProviderBadRequestError
    from server.models import openai_client

    class ErrorBody(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'{"error":{"message":"synthetic rejection"}}'

    client = openai_client("https://unused.invalid", "test-secret", "model")
    client._client = httpx.AsyncClient(
        base_url="https://unused.invalid",
        transport=httpx.MockTransport(lambda request: httpx.Response(400, stream=ErrorBody())),
    )
    try:
        with pytest.raises(ProviderBadRequestError, match="synthetic rejection"):
            async for _ in client.stream([{"role": "user", "content": "synthetic"}]):
                pass
    finally:
        await client.close()


def test_observed_conditional_recommendation_violates_frozen_negative_requirement():
    from server.services.task_checks import check_function
    from scripts.a2a_loss.sample import rule

    code = (
        "def charge(weight_units, remote, island, coupon):\n"
        " return 199+weight_units*25+(499 if island==1 else (299 if remote==1 else 0))-(100 if coupon==1 else 0)"
    )
    with pytest.raises(ValueError, match="加减乘"):
        check_function(code, rule())


@pytest.mark.asyncio
async def test_model_shortened_artifact_id_is_never_silently_repaired(tmp_path):
    from scripts.a2a_loss.run import execute

    class ShortenedReference(ScriptedModel):
        def candidate(self, contract, body, records):
            result = super().candidate(contract, body, records)
            if contract.agent_name == "coder":
                result["artifacts"] = [r["artifact_id"] for r in result["artifacts"]]
            return result

    trace = Trace()
    host = HostService(tmp_path, ShortenedReference(trace), seed=False)
    agents(host, False)
    try:
        root = await host.project_tasks.create(payload("shortened-reference"))
        await execute(host, root["contract"]["task_id"])
        records = await host.project_tasks.list()
        coder = next(r for r in records if r["contract"]["agent_name"] == "coder")
        assert coder["status"] == "blocked"
        assert "artifacts.0" in coder["attempts"][0]["error"]
        assert coder["attempts"][0]["result"] is None
        assert (await host.engine.tasks.get(root["contract"]["task_id"])).status != "accepted"
    finally:
        await host.close()
