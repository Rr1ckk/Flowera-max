import runpy
import unittest
from pathlib import Path
check=runpy.run_path(str(Path(__file__).resolve().parent/"verify-season-feed-delta.py"))["check"]
def feed(items,date="a"):
    return ('<yml_catalog date="'+date+'"><shop><name>Flowera</name><offers>'+''.join('<offer id="'+i+'"><price>'+p+'</price></offer>' for i,p in items)+'</offers></shop></yml_catalog>').encode()
class Test(unittest.TestCase):
    def test_reorder_only(self):
        check(feed([("1","100"),("2","200")]),feed([("2","200"),("1","100")],"b"))
    def test_price_membership_duplicates_rejected(self):
        before=feed([("1","100"),("2","200")])
        for items in [[("1","110"),("2","200")],[("1","100")],[("1","100"),("1","100")]]:
            with self.assertRaises(ValueError):check(before,feed(items))
if __name__=="__main__":unittest.main()
