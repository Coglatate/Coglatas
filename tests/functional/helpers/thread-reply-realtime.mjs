// Test-only synchronization: observe real SignalR delivery, never alter requests,
// simulate events, retain message bodies, or publish event identifiers.
export function observeThreadReplyEvents(page, pageUrl, conversationId, rootMessageId) {
  const origin = new URL(pageUrl);
  const subscriptions = new Map();
  const created = new Set();
  let changed = false;
  let overflow = false;
  let disposed = false;

  const onSocket = (socket) => {
    const url = new URL(socket.url());
    if (disposed || url.pathname !== '/hubs/app' || url.host !== origin.host ||
        url.protocol !== (origin.protocol === 'https:' ? 'wss:' : 'ws:')) {return;}
    const receive = ({ payload }) => {
      if (disposed) {return;}
      const data = typeof payload === 'string' ? payload : Buffer.isBuffer(payload) ? payload.toString('utf8') : '';
      for (const record of data.split('\u001e')) {
        if (!record) {continue;}
        let invocation;
        try { invocation = JSON.parse(record); } catch { continue; }
        if (invocation?.type !== 1 || invocation.target !== 'DurableEvent' ||
            !Array.isArray(invocation.arguments) || invocation.arguments.length !== 1) {continue;}
        const event = invocation.arguments[0];
        if (event?.payloadSchemaVersion !== 1) {continue;}
        const body = event.payload;
        if (event.eventType === 'Messaging.MessageCreated.v1' &&
            event.aggregateType === 'Message' && body?.message?.conversationId === conversationId &&
            body.message.threadRootMessageId === rootMessageId &&
            typeof body.message.id === 'string' && body.message.id === event.aggregateId) {
          if (created.size >= 8 && !created.has(body.message.id)) {overflow = true;}
          else {created.add(body.message.id);}
        }
        if (event.eventType === 'Messaging.ThreadChanged.v1' &&
            event.aggregateType === 'MessageThread' && event.aggregateId === rootMessageId &&
            body?.conversationId === conversationId && body.threadRootMessageId === rootMessageId &&
            body.change === 'replyCreated' && body.requiresRefetch === true) {changed = true;}
      }
    };
    const close = () => {
      socket.off('framereceived', receive);
      socket.off('close', close);
      subscriptions.delete(socket);
    };
    subscriptions.set(socket, close);
    socket.on('framereceived', receive);
    socket.on('close', close);
  };
  page.on('websocket', onSocket);
  return {
    hasDelivered: (replyId) => !disposed && !overflow && changed && created.has(replyId),
    dispose: () => {
      if (disposed) {return;}
      disposed = true;
      page.off('websocket', onSocket);
      for (const close of subscriptions.values()) {close();}
      created.clear();
    }
  };
}
