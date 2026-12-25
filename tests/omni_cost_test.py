"""python3 -I -B tests/omni_cost_test.py"""
import importlib.util
import json
from pathlib import Path
import unittest


spec = importlib.util.spec_from_file_location(
    'cups_cost', Path(__file__).resolve().parents[1] / 'scripts/omni/cups_cost.py')
cost = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cost)


def sample():
    return {
        'total_input_tokens': 1101, 'total_output_tokens': 57920,
        'total_thought_tokens': 100, 'total_tokens': 59121,
        'input_tokens_by_modality': [
            {'modality': 'image', 'tokens': 1000}, {'modality': 'text', 'tokens': 101}],
        'output_tokens_by_modality': [{'modality': 'video', 'tokens': 57920}],
        'total_cached_tokens': 0, 'total_tool_use_tokens': 0,
    }


class Cost(unittest.TestCase):
    def test_single_clip_native_audio_priced_once(self):
        u = sample()
        result = cost.summarize(u)
        self.assertEqual(sample(), u)
        self.assertTrue(result['usage_complete'])
        self.assertFalse(result['video_tokens_inferred'])
        self.assertEqual(result['input_usd'], 0.0016515)
        self.assertEqual(result['video_usd'], 0.69504)
        self.assertEqual(result['thought_usd'], 0.0009)
        self.assertEqual(result['text_usd'], 0)
        self.assertEqual(result['estimated_usd'], 0.6975915)

    def test_use_reported_modalities_and_separate_thoughts(self):
        u = sample()
        u['output_tokens_by_modality'] = [
            {'modality': 'VIDEO', 'tokens': 57910}, {'modality': 'text', 'tokens': 10}]
        result = cost.summarize(u)
        self.assertEqual(result['video_usd'], 0.69492)
        self.assertEqual(result['estimated_usd'], 0.6975615)
        del u['total_output_tokens'], u['total_input_tokens']
        self.assertEqual(cost.summarize(u), result)

    def test_projected_modality_only_when_consistent(self):
        u = sample()
        del u['output_tokens_by_modality']
        self.assertTrue(cost.summarize(u)['video_tokens_inferred'])
        self.assertEqual(cost.summarize(u)['estimated_usd'], 0.6975915)
        del u['total_thought_tokens']
        self.assertIsNone(cost.summarize(u)['estimated_usd'])
        u['total_tokens'] -= 100
        self.assertEqual(cost.summarize(u)['estimated_usd'], 0.6966915)
        u['total_output_tokens'] = 27000
        self.assertIsNone(cost.summarize(u)['estimated_usd'])

    def test_missing_usage_retains_only_the_conditional_clip_estimate(self):
        for value in (None, {}, 2, 'private', ['private'], {'unknown': 'private'}):
            result = cost.summarize(value)
            self.assertFalse(result['usage_complete'])
            self.assertIsNone(result['video_usd'])
            self.assertIsNone(result['estimated_usd'])
            self.assertEqual(result['video_only_fallback_usd'], 0.69504)
            self.assertNotIn('private', json.dumps(result))

    def test_inconsistent_fields_or_unpriced_usage_do_not_create_a_total(self):
        for patch in [
            {'total_thought_tokens': -1}, {'total_input_tokens': True},
            {'total_thought_tokens': 0.0}, {'total_tool_use_tokens': 30},
            {'total_tokens': 59021}, {'total_cached_tokens': 3},
            {'total_output_tokens': 'private'}, {'total_input_tokens': 2 ** 65},
            {'input_tokens_by_modality': None},
            {'output_tokens_by_modality': ['private']},
            {'output_tokens_by_modality': [{'modality': ['private'], 'tokens': 57920}]},
            {'output_tokens_by_modality': [{'modality': 'private', 'tokens': 57920}]},
            {'output_tokens_by_modality': [{'modality': 'video', 'tokens': 28960}] * 2},
            {'output_tokens_by_modality': [
                {'modality': 'video', 'tokens': 57900}, {'modality': 'audio', 'tokens': 20}]},
        ]:
            result = cost.summarize({**sample(), **patch})
            self.assertFalse(result['usage_complete'])
            self.assertIsNone(result['estimated_usd'])
            self.assertNotIn('private', json.dumps(result))


if __name__ == '__main__':
    unittest.main()
