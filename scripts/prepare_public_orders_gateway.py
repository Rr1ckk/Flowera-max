"""Construct a reviewed public intake candidate; never apply it here."""
from copy import deepcopy
from release_founder_gateway import FUNCTION, PRIVATE_PATHS, require

def build_public_orders_spec(original):
    candidate = deepcopy(original)
    paths = candidate.get("paths")
    require(isinstance(paths, dict) and "/api/orders" not in paths,
            "Expected a closed public intake baseline.")
    require(all(path in paths for path in PRIVATE_PATHS),
            "Protected cabinet routes must already exist.")
    templates = []
    for path, method in (("/cabinet", "get"), ("/cabinet/login", "post"),
                         ("/cabinet/orders", "get"), ("/cabinet/orders", "post")):
        operation = paths.get(path, {}).get(method, {})
        integration = operation.get("x-yc-apigateway-integration", {})
        require(integration.get("function_id") == FUNCTION and
                str(integration.get("payload_format_version")) == "2.0" and
                (integration.get("tag") or "$latest") == "$latest" and
                bool(integration.get("service_account_id")),
                "Unexpected existing function integration.")
        templates.append(integration)
    require(all(item == templates[0] for item in templates),
            "Existing cabinet integrations differ; review before opening intake.")
    require(not any(path.startswith("/api/") for path in paths),
            "Unexpected existing API routes; review before opening intake.")
    paths["/api/orders"] = {
        method: {"x-yc-apigateway-integration": deepcopy(templates[0]),
                 "responses": {"default": {"description": "Order intake response"}}}
        for method in ("options", "post")
    }
    # Never copy an entire cabinet operation: no cabinet-specific security,
    # parameters, or request transformations should be inherited blindly.
    return candidate
