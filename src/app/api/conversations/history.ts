export const historyPageSize = 100;

export const historyMessage = {
  id: true,
  role: true,
  content: true,
  createdAt: true,
  assistantGeneration: { select: { id: true, status: true, error: true, model: true } },
} as const;

export function chronologicalPage<Message>(descending: Message[]) {
  return {
    messages: descending.slice(0, historyPageSize).reverse(),
    hasOlderMessages: descending.length > historyPageSize,
  };
}
