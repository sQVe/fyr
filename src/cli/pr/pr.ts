import type { FileSystem } from 'effect';
import type { SecureRandom } from 'effect/crypto';

import type { Git } from '../../core/git.ts';
import type { Lock } from '../../core/lock.ts';
import type { Gh } from '../../core/pr/gh/gh.ts';
import type { Command } from '../options.ts';
import { prFeedbackCommand } from './feedback/feedback.ts';
import { prFeedbackPublishCommand } from './feedback/publish.ts';
import { prMergeCommand } from './merge.ts';
import { prParentCommand } from './parent.ts';
import { prPublishCommand } from './publish/publish.ts';
import { prRebasedCommand } from './rebased.ts';
import { prRestackCommand } from './restack.ts';
import { prStackCommand, prStackOnlyCommand } from './stack.ts';
import { prStatusCommand } from './status.ts';
import { prWaitCommand } from './wait.ts';

export interface CliEffects {
  ghRepository: string | undefined;
  // The folder in which each `pr feedback` read makes a new folder for its full logs.
  temporaryFolder: string;
}

export const prCommands: readonly Command<
  CliEffects,
  Gh | Git | FileSystem.FileSystem | Lock | SecureRandom.SecureRandom
>[] = [
  prStatusCommand,
  prStackCommand,
  prStackOnlyCommand,
  prParentCommand,
  prRebasedCommand,
  prRestackCommand,
  prPublishCommand,
  prFeedbackCommand,
  prFeedbackPublishCommand,
  prWaitCommand,
  prMergeCommand,
];
