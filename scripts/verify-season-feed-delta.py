"""A seasonal save may reorder offers, not change their values or eligibility."""
import subprocess
from pathlib import Path
import xml.etree.ElementTree as ET

def element(e):
    return (e.tag, tuple(sorted(e.attrib.items())), (e.text or "").strip(),
            tuple(element(child) for child in e))

def snapshot(raw):
    root = ET.fromstring(raw)
    shop = root.find("shop")
    if shop is None:
        raise ValueError("Missing shop")
    offers = shop.find("offers")
    if offers is None:
        raise ValueError("Missing offers")
    mapping = {}
    for offer in offers:
        id = offer.get("id")
        if offer.tag != "offer" or not id or id in mapping:
            raise ValueError("Invalid or duplicate offer")
        mapping[id] = element(offer)
    if not mapping:
        raise ValueError("Empty offer set")
    return root.tag, {k:v for k,v in root.attrib.items() if k!="date"}, tuple(element(e) for e in shop if e.tag!="offers"), mapping

def check(before, after):
    if snapshot(before) != snapshot(after):
        raise ValueError("Season change affects offer content, prices or eligibility")

if __name__ == "__main__":
    for name in ["yandex.yml","vk.yml"]:
        check(subprocess.check_output(["git","show","HEAD:"+name]),Path(name).read_bytes())
        print(name+": unchanged offer content and eligibility; order/date may differ.")
