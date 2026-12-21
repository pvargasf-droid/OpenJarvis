"""LiteRT-LM uses the OpenAI-compatible local server contract."""

from openjarvis.core.config import JarvisConfig
from openjarvis.core.registry import EngineRegistry
from openjarvis.engine._discovery import _make_engine
from openjarvis.engine._openai_compat import _OpenAICompatibleEngine


def test_litert_lm_is_registered_with_configurable_local_host() -> None:
    from openjarvis.engine.openai_compat_engines import LiteRTLMEngine

    # The suite clears global registries per test; restore the built-in entry.
    EngineRegistry.register_value("litert_lm", LiteRTLMEngine)
    assert EngineRegistry.get("litert_lm") is LiteRTLMEngine
    config = JarvisConfig()
    config.engine.litert_lm.host = "http://127.0.0.1:9379"
    engine = _make_engine("litert_lm", config)
    try:
        assert isinstance(engine, _OpenAICompatibleEngine)
        assert str(engine._client.base_url) == "http://127.0.0.1:9379"
        assert engine.engine_id == "litert_lm"
    finally:
        engine.close()
