import { describe, it, expect, vi } from 'vitest';
import { ObjectId } from 'mongodb';
import { LessonChatService } from '../services/LessonChatService.js';

/**
 * Lesson chat must (a) answer from the current lesson, and (b) never fetch or
 * answer content the learner is not allowed to read. Both responsibilities sit
 * behind ItemService.readItem, so these specs pin the handoff to it as well as
 * the prompt content sent to the AI provider.
 */

function makeService(itemResult: any = makeItem(), version: any = null) {
  const itemService = {
    readItem: vi.fn(async () => {
      if (itemResult instanceof Error) throw itemResult;
      return itemResult;
    }),
  };
  const courseRepo = {
    readVersion: vi.fn(async () => version),
  };
  const itemRepo = {
    readItemsGroup: vi.fn(async () => ({ items: [] as any[] })),
  };
  const minimax = {
    askText: vi.fn(async () => 'A process has its own memory; a thread shares it.'),
  };

  const service = new LessonChatService(
    itemService as any,
    courseRepo as any,
    itemRepo as any,
    minimax as any
  );

  return { service, itemService, courseRepo, itemRepo, minimax };
}

function makeItem(overrides: Record<string, any> = {}) {
  return {
    _id: 'item-1',
    name: 'Processes and threads',
    type: 'BLOG',
    description: 'An introduction to concurrency.',
    details: {
      content: 'A process is an independent program in execution. A thread is the smallest unit of execution inside a process.',
    },
    ...overrides,
  };
}

const CONTEXT = {
  courseId: '64b000000000000000000001',
  courseVersionId: '64b000000000000000000002',
  itemId: '64b000000000000000000003',
  moduleId: '64b000000000000000000004',
  sectionId: '64b000000000000000000005',
};

describe('LessonChatService', () => {
  it('answers with lesson content and the current question', async () => {
    const { service, minimax } = makeService();

    const result = await service.answerLessonQuestion(
      new ObjectId(),
      'What is the difference between a process and a thread?',
      CONTEXT
    );

    expect(minimax.askText).toHaveBeenCalledTimes(1);
    const [system, user, maxTokens] = (minimax.askText as any).mock.calls[0];
    expect(system).toContain('ViBe');
    expect(user).toContain('A process is an independent program');
    expect(user).toContain('What is the difference between a process and a thread?');
    expect(maxTokens).toBe(1200);

    expect(result).toEqual({
      response: 'A process has its own memory; a thread shares it.',
      courseId: CONTEXT.courseId,
      courseVersionId: CONTEXT.courseVersionId,
      itemId: CONTEXT.itemId,
    });
  });

  it('passes the authorized lesson ids through to ItemService', async () => {
    const { service, itemService } = makeService();

    await service.answerLessonQuestion(new ObjectId('64b000000000000000000009'), 'Explain this', CONTEXT);

    expect(itemService.readItem).toHaveBeenCalledWith(
      '64b000000000000000000009',
      CONTEXT.courseVersionId,
      CONTEXT.itemId,
      CONTEXT.courseId,
      CONTEXT.moduleId,
      CONTEXT.sectionId,
      undefined
    );
  });

  it('resolves module and section when the client did not send them', async () => {
    const version = {
      modules: [
        {
          moduleId: CONTEXT.moduleId,
          sections: [{ sectionId: CONTEXT.sectionId, itemsGroupId: 'group-1' }],
        },
      ],
    };
    const { service, itemService, courseRepo, itemRepo } = makeService(makeItem(), version);
    itemRepo.readItemsGroup.mockResolvedValueOnce({ items: [{ _id: CONTEXT.itemId }] });

    await service.answerLessonQuestion(new ObjectId(), 'Explain this', {
      ...CONTEXT,
      moduleId: undefined,
      sectionId: undefined,
    });

    expect(courseRepo.readVersion).toHaveBeenCalledWith(CONTEXT.courseVersionId);
    expect(itemService.readItem).toHaveBeenCalledWith(
      expect.any(String),
      CONTEXT.courseVersionId,
      CONTEXT.itemId,
      CONTEXT.courseId,
      CONTEXT.moduleId,
      CONTEXT.sectionId,
      undefined
    );
  });

  it('does not call the AI provider when the learner is not authorized', async () => {
    const denied = new Error('You are not enrolled in this course version');
    const { service, minimax } = makeService(denied);

    await expect(
      service.answerLessonQuestion(new ObjectId(), 'Explain this', CONTEXT)
    ).rejects.toThrow('not enrolled');

    expect(minimax.askText).not.toHaveBeenCalled();
  });

  it('caps very long lesson content before sending it to the provider', async () => {
    const { service, minimax } = makeService(
      makeItem({ details: { content: 'x'.repeat(20_000) } })
    );

    await service.answerLessonQuestion(new ObjectId(), 'Summarize this', CONTEXT);

    const user = (minimax.askText as any).mock.calls[0][1] as string;
    expect(user).toContain('[Lesson content truncated]');
    expect(user.length).toBeLessThan(9_000);
  });

  it('rejects an empty AI answer instead of showing a blank bubble', async () => {
    const { service, minimax } = makeService();
    minimax.askText.mockResolvedValueOnce('   ');

    await expect(
      service.answerLessonQuestion(new ObjectId(), 'Explain this', CONTEXT)
    ).rejects.toThrow('empty answer');
  });
});
