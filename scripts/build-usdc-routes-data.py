import csv
import json
from pathlib import Path


source = Path.home() / "memory/dane_ba219b/files/paid-microtasks/x402-usdc-mainnet-routes.csv"
target = Path(__file__).resolve().parents[1] / "workers/usdc-routes-data.json"

with source.open(encoding="utf-8", newline="") as stream:
    rows = list(csv.DictReader(stream))

dates = {row["checked_utc"] for row in rows}
if not rows or len(dates) != 1 or not all(dates):
    raise ValueError("Expected a nonempty snapshot with a single verification date")


def schemes(value):
    return [] if value == "not_listed" else value.split("|")


chains = [
    {
        "chain": row["chain_name"],
        "caip2_mainnet": row["caip2_mainnet"],
        "native_usdc_contract_or_mint": row["native_usdc_contract_or_mint"],
        "cdp_schemes": schemes(row["coinbase_cdp_schemes"]),
        "circle_facilitator_schemes": schemes(row["circle_facilitator_schemes"]),
        "circle_gateway_nanopayments_schemes": schemes(row["circle_gateway_nanopayments_scheme"]),
        "circle_gateway_domain_id": row["circle_gateway_domain_id"],
        "circle_gateway_sdk_chain_name": row["circle_gateway_sdk_chain_name"],
        "gateway_standard_attestation_low_seconds": row["gateway_standard_attestation_low_seconds"],
        "gateway_standard_attestation_high_seconds": row["gateway_standard_attestation_high_seconds"],
        "sources": {key.removesuffix("_source_url"): value for key, value in row.items() if key.endswith("_source_url")},
    }
    for row in rows
]
target.write_text(json.dumps({"verified_on": dates.pop(), "chains": chains}, indent=2) + "\n", encoding="utf-8")
