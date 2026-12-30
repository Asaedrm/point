"""Validate a desktop promotion before starting the universal build or using any signing key."""
import json
import os
from urllib.error import HTTPError
from urllib.request import build_opener, HTTPRedirectHandler
from receive import DOMAINS, require, version_tuple


class DirectOnly(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def latest(channel):
    url = f"https://app.{DOMAINS[channel]}/desktop/{channel}/latest.json"
    try:
        with build_opener(DirectOnly).open(url, timeout=10) as response:
            require(response.status == 200)
            raw = response.read(65537)
            require(len(raw) <= 65536)
            return json.loads(raw)
    except HTTPError as err:
        if err.code == 404:
            return {"version": "0.3.0"}
        raise


def check(channel, version, revision):
    if version_tuple(version) <= version_tuple(latest(channel)["version"]):
        raise ValueError("El canal requiere una versión más reciente.")
    if channel == "production":
        candidate = latest("staging")
        if candidate["version"] != version or candidate.get("revision") != revision:
            raise ValueError("Prueba esa versión de escritorio en staging con la misma revisión.")


if __name__ == "__main__":
    check(os.environ["CHANNEL"], os.environ["VERSION"], os.environ["GITHUB_SHA"])
