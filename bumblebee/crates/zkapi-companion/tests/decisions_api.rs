use serde_json::json;
use zkapi_companion::compat::openrouter_request;

#[test]
fn decisions_request_uses_openrouter_alpha_path_and_preserves_typed_questions() {
    let request = json!({
        "model": "typesafe/jev-1.13",
        "questions": {
            "is_bug": {
                "criteria": {
                    "false": "The customer is asking a question or requesting a feature.",
                    "true": "The customer describes broken or unexpected product behavior."
                },
                "instructions": "Is the customer reporting a software defect?",
                "type": "noul"
            },
            "team": {
                "criteria": {
                    "account": "Login, permissions, or profile issues.",
                    "frontend": "Rendering, layout, or browser compatibility issues.",
                    "payments": "Checkout, billing, or payment processing issues."
                },
                "instructions": "Which team should own this ticket?",
                "type": "choice"
            },
            "urgency": {
                "criteria": [
                    "Can wait for the next release",
                    "Should be fixed this week",
                    "Blocking revenue right now"
                ],
                "instructions": "How urgent is this ticket?",
                "type": "score"
            }
        },
        "state": {
            "customer_tier": "enterprise",
            "ticket": "Checkout shows a blank screen after clicking Pay."
        }
    });

    let (path, forwarded) = openrouter_request("/v1/decisions", request.clone());

    assert_eq!(path, "/api/alpha/decisions");
    assert_eq!(forwarded, request);
}

#[test]
fn decisions_upstream_path_is_idempotent() {
    let request = json!({
        "model": "typesafe/jev-1.13",
        "questions": { "urgent": { "criteria": ["no", "yes"], "type": "score" } },
        "state": { "ticket": "broken" }
    });

    let (path, forwarded) = openrouter_request("/api/alpha/decisions", request.clone());

    assert_eq!(path, "/api/alpha/decisions");
    assert_eq!(forwarded, request);
}
