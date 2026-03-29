import { ConnectionPushNotifier } from './connection-push.notifier';

describe('ConnectionPushNotifier', () => {
  it('resolves after notifyConnectionRequest', async () => {
    const notifier = new ConnectionPushNotifier();
    await expect(
      notifier.notifyConnectionRequest('user-recv', {
        requestId: 'r1',
        senderId: 'user-send',
        introPreview: 'Hi',
      }),
    ).resolves.toBeUndefined();
  });
});
