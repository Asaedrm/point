"""Render a Traefik dynamic file for review. Do not change live DNS or proxy settings."""
import json
import sys
from receive import DOMAINS


def routes(channel):
    domain = DOMAINS[channel]
    http = {"routers": {}, "services": {}}
    for role, port, names in (
        ("api", 4303, ["api."]),
        ("web", 8080, ["", "www.", "app.", "caja.", "admin.", "wallet."]),
    ):
        alias = f"cobrario-{channel}-{role}"
        http["routers"][alias] = {
            "entryPoints": ["https"],
            "rule": " || ".join(f"Host(`{prefix}{domain}`)" for prefix in names),
            "tls": {"certResolver": "letsencrypt"},
            "service": alias,
        }
        http["services"][alias] = {"loadBalancer": {
            "passHostHeader": True, "servers": [{"url": f"http://{alias}:{port}"}],
        }}
    if channel == "staging":
        # Decouple slow clients from the upstream file server. Buffer only
        # archive responses and leave manifests and API streaming untouched.
        name = "cobrario-staging-updates"
        http["middlewares"] = {
            name: {"buffering": {"maxResponseBodyBytes": 134217728,
                                  "memResponseBodyBytes": 1048576, "maxRequestBodyBytes": 1024}},
            name + "-limit": {"inFlightReq": {"amount": 20}},
        }
        http["routers"][name] = {
            **http["routers"]["cobrario-staging-web"],
            "rule": (f"Host(`app.{domain}`) && PathPrefix(`/desktop/staging/`) && "
                     "PathRegexp(`[.]tar[.]gz$`)"),
            "priority": 300,
            "middlewares": [name + "-limit", name],
        }
    return {"http": http}


if __name__ == "__main__":
    print(json.dumps(routes(sys.argv[1]), indent=2))
