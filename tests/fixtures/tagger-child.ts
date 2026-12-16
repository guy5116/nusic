// The tagger as a separate OS process (phase-4 fault injection): it writes each job it is sent
// and answers, so a test can kill it at any moment of a write.
import type { TagJob } from '../../src/main/tags/taglib-tag-writer';
import { writeTags } from '../../src/utility/tag-core';

process.on('message', (job: TagJob) => {
  void writeTags(job).then((reply) => process.send?.(reply));
});
process.send?.('ready');
