pub(crate) fn matches_litert_endpoint(
    engine: &str,
    running_model: &str,
    selected_model: &str,
) -> bool {
    engine == "litert_lm" && !selected_model.is_empty() && running_model == selected_model
}

#[cfg(test)]
mod tests {
    use super::matches_litert_endpoint;

    #[test]
    fn only_attaches_to_the_selected_litert_engine_and_model() {
        assert!(matches_litert_endpoint(
            "litert_lm",
            "gemma4-12b-gpu",
            "gemma4-12b-gpu"
        ));
        assert!(!matches_litert_endpoint(
            "ollama",
            "gemma4-12b-gpu",
            "gemma4-12b-gpu"
        ));
        assert!(!matches_litert_endpoint(
            "litert_lm",
            "qwen3:0.6b",
            "gemma4-12b-gpu"
        ));
    }
}
