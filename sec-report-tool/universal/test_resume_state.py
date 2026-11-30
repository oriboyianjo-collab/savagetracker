import unittest
from resume_state import sanitized
from publication import INVENTORY_SHA

class ResumeTests(unittest.TestCase):
    def sample(self):return {'schema_version':1,'inventory_sha256':INVENTORY_SHA,'pass_id':'universe-20261116-6315-connect-v1','as_of':'2026-11-15','complete_pass':False,'access_held':True,'access_hold_reason':'outside body data','rows':[{'symbol':'ABC','rank':1,'status':'held','reason':'private body text','reports':{},'ledger':[],'raw':'private HTML','unresolved_slots':['2026-Q4','private text'],'profile':'private guessed profile'}]}
    def test_minimal_core_fields(self):s=sanitized(self.sample());self.assertEqual(s['rows'][0]['symbol'],'ABC');self.assertTrue(s['access_held']);self.assertEqual(s['pass_id'],'universe-20261116-6315-connect-v1')
    def test_no_free_reason_or_raw(self):s=str(sanitized(self.sample()));self.assertNotIn('private',s);self.assertNotIn('outside body',s)
    def test_safe_unresolved_slots(self):self.assertEqual(sanitized(self.sample())['rows'][0]['unresolved_slots'],['2026-Q4'])
    def test_hash_binding(self):x=self.sample();x['inventory_sha256']='bad';self.assertRaises(ValueError,sanitized,x)
    def test_pass_id(self):x=self.sample();x['pass_id']='$(arbitrary)';self.assertRaises(ValueError,sanitized,x)
    def with_cp(self,**cp):x=self.sample();x['checkpoints']={'DLTR':cp};return x
    def test_fy2019_fy_ends_accepted(self):s=sanitized(self.with_cp(fy_ends=[['2020-02-01',2019]]));self.assertEqual(s['checkpoints']['DLTR']['fy_ends'],[['2020-02-01',2019]])
    def test_fy2019_rejected_q4_accepted(self):s=sanitized(self.with_cp(rejected_q4=[2019]));self.assertEqual(s['checkpoints']['DLTR']['rejected_q4'],[2019])
    def test_fy2018_still_rejected(self):self.assertRaises(ValueError,sanitized,self.with_cp(fy_ends=[['2019-02-02',2018]]));self.assertRaises(ValueError,sanitized,self.with_cp(rejected_q4=[2018]))
if __name__=='__main__':unittest.main(verbosity=2)
