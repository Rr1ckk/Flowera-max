from decimal import Decimal
from pathlib import Path
import runpy
import unittest

module = runpy.run_path(str(Path(__file__).with_name("cloud-timers.py")))
rules,verify,estimate = (module[k] for k in ("rules","verify","estimate"))


class Plan(unittest.TestCase):
    def setUp(self):
        self.targets = {name:dict(folder=f*20,function=g*20,invoker=i*20,tag="release-abcdef123456")
                        for name,f,g,i in [("notice","a","b","c"),("fallback","d","e","f")]}
        self.current = {job:dict(body,id=str(n)*20,status="ACTIVE")
                        for n,(job,body) in enumerate(rules(self.targets).items())}

    def test_cost(self):
        self.assertEqual(estimate()["ticks"],13392)
        self.assertEqual(estimate()["budget"],"unknown")
        self.assertEqual(estimate(extra=Decimal("1"))["budget"],"within-model")
        for params in ({"fallback_memory":512},{"versions":2},{"gets":2},{"extra":Decimal("3")},
                       {"seconds":{"catalog":60,"max":60,"flowwow":60}}):
            self.assertEqual(estimate(**params)["budget"],"over")
        self.assertRaises(ValueError,estimate,extra=Decimal("-1"))

    def test_identity(self):
        for key,value in (("tag","$latest"),("folder","a"*20),("function","d4ebrvmkuoghtbka22dc")):
            altered = dict(self.targets,fallback={**self.targets["fallback"],key:value})
            self.assertRaises(ValueError,rules,altered)

    def test_slots(self):
        ids = verify(self.targets,self.current)
        self.assertEqual(len(set(ids.values())),3)
        for job,period in [("max",5),("catalog",15),("flowwow",30)]:
            timer = self.current[job]["rule"]["timer"]
            self.assertEqual(timer["payload"],job)
            minutes = list(map(int,timer["cronExpression"].split()[0].split(",")))
            self.assertEqual(minutes,list(range(minutes[0],60,period)))
            self.assertLess(minutes[0],period)

    def test_drift(self):
        for key,value in (("id","1"*20),("status","PAUSED"),("folderId","a"*20)):
            bad = dict(self.current,flowwow={**self.current["flowwow"],key:value})
            self.assertRaises(ValueError,verify,self.targets,bad)
        self.current["max"]["rule"]["timer"]["invokeFunction"]["retrySettings"] = {"retryAttempts":1}
        self.assertRaises(ValueError,verify,self.targets,self.current)


if __name__ == "__main__":
    unittest.main()
