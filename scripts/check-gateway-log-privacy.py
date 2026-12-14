"""Read-only release metadata diagnostics. Never submit a probe or fetch logs."""
import runpy
import time
import urllib.error
import urllib.parse
from release_founder_gateway import GATEWAY, GATEWAY_URL

BASELINE = "d4eeh1cam7u0ke8g6i6l"
DESCRIPTION = "Flowera orders 49372518107 catalog active"


def metadata(stage, request, url, token):
    # Only the two GETs below. No retry of OIDC or a mutation.
    for attempt in range(3):
        try:
            return request(url, token)
        except urllib.error.HTTPError as error:
            if error.code not in (502, 503, 504) or attempt == 2:
                raise SystemExit(f"{stage}: HTTP {error.code}. Inconclusive.") from None
            time.sleep(2 ** attempt)
        except Exception:
            raise SystemExit(f"{stage}: metadata unavailable. Inconclusive.") from None


def main():
    release = runpy.run_path("scripts/release-orders-oidc.py")
    try:
        token = release["oidc"]()
    except urllib.error.HTTPError as error:
        raise SystemExit(f"Authentication: HTTP {error.code}. Inconclusive.") from None
    except Exception:
        raise SystemExit("Authentication unavailable. Inconclusive.") from None

    url = release["FUNCTION"] + "/versions:byTag?" + urllib.parse.urlencode(
        {"functionId": release["FID"], "tag": "$latest"})
    version = metadata("Function version", release["request"], url, token)
    if version.get("id") != BASELINE or version.get("description") != DESCRIPTION:
        raise SystemExit("Release differs from baseline. Inconclusive.")
    gateway = metadata("Gateway", release["request"], GATEWAY_URL, token)
    if gateway.get("id") != GATEWAY or gateway.get("status") != "ACTIVE":
        raise SystemExit("Gateway identity or status differs. Inconclusive.")
    if (gateway.get("logOptions") or {}).get("disabled") is True:
        raise SystemExit("Gateway logging disabled. Historical and order privacy unverified.")
    # https://yandex.cloud/ru/docs/logging/migration-to-monium
    raise SystemExit("Logging not confirmed disabled. Legacy Cloud Logging API unavailable. "
                     "Approve an isolated Monium check. No probe sent. Privacy unverified.")


if __name__ == "__main__":
    main()
