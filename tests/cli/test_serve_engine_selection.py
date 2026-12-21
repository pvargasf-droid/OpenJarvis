import importlib

serve_module = importlib.import_module("openjarvis.cli.serve")


def test_explicit_litert_engine_disables_additional_engine_discovery():
    assert serve_module._should_discover_additional_engines("litert_lm") is False
    assert serve_module._should_discover_additional_engines("ollama") is True
    assert serve_module._should_discover_additional_engines(None) is True
