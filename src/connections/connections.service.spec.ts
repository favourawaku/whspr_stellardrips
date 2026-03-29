import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { NotificationsService } from '../notifications/notifications.service';
import { InAppNotificationType } from '../notifications/entities/notification.entity';
import { ConnectionPushNotifier } from './connection-push.notifier';
import { ConnectionsRepository, canonicalPair } from './connections.repository';
import { ConnectionsService, CONNECTION_NOTIFY_SLA_MS } from './connections.service';
import { ConnectionListSortField, ConnectionRequestDirection } from './dto/connection.dto';
import { ConnectionRequest, ConnectionRequestStatus } from './entities/connection-request.entity';
import { ProfessionalConnection } from './entities/professional-connection.entity';

describe('canonicalPair', () => {
  it('orders two UUIDs lexicographically', () => {
    const a = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const b = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    expect(canonicalPair(b, a)).toEqual([a, b]);
    expect(canonicalPair(a, b)).toEqual([a, b]);
  });
});

describe('ConnectionsService', () => {
  let service: ConnectionsService;
  let repo: jest.Mocked<ConnectionsRepository>;
  let notifications: jest.Mocked<Pick<NotificationsService, 'createNotification'>>;
  let push: jest.Mocked<Pick<ConnectionPushNotifier, 'notifyConnectionRequest'>>;

  const sender = '11111111-1111-1111-1111-111111111111';
  const receiver = '22222222-2222-2222-2222-222222222222';
  const third = '33333333-3333-3333-3333-333333333333';

  beforeEach(async () => {
    const repoMock: jest.Mocked<ConnectionsRepository> = {
      userExists: jest.fn(),
      findPendingRequestBetween: jest.fn(),
      findConnectionRequestById: jest.fn(),
      findLatestDeclinedBetween: jest.fn(),
      saveRequest: jest.fn(),
      listRequestsForUser: jest.fn(),
      findProfessionalConnection: jest.fn(),
      saveConnection: jest.fn(),
      deleteProfessionalConnection: jest.fn(),
      findAllConnectionsForUser: jest.fn(),
      countMutualProfessionals: jest.fn(),
      listMutualProfessionalUserIds: jest.fn(),
      refreshMutualCountsForUsers: jest.fn(),
    } as unknown as jest.Mocked<ConnectionsRepository>;

    notifications = { createNotification: jest.fn().mockResolvedValue({} as any) };
    push = { notifyConnectionRequest: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ConnectionsService,
        { provide: ConnectionsRepository, useValue: repoMock },
        { provide: NotificationsService, useValue: notifications },
        { provide: ConnectionPushNotifier, useValue: push },
      ],
    }).compile();

    service = module.get(ConnectionsService);
    repo = module.get(ConnectionsRepository);
  });

  describe('sendRequest', () => {
    it('creates request and notifies in-app + push within SLA window', async () => {
      repo.userExists.mockImplementation(async (id) => id === sender || id === receiver);
      repo.findProfessionalConnection.mockResolvedValue(null);
      repo.findPendingRequestBetween.mockResolvedValue(null);
      repo.findLatestDeclinedBetween.mockResolvedValue(null);

      const saved = Object.assign(new ConnectionRequest(), {
        id: 'req-1',
        senderId: sender,
        receiverId: receiver,
        introMessage: 'Hello',
        status: ConnectionRequestStatus.PENDING,
        createdAt: new Date(),
        respondedAt: null,
      });
      repo.saveRequest.mockResolvedValue(saved);

      const t0 = Date.now();
      const result = await service.sendRequest(sender, {
        receiverId: receiver,
        introMessage: 'Hello',
      });
      const elapsed = Date.now() - t0;

      expect(result.id).toBe('req-1');
      expect(notifications.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: receiver,
          type: InAppNotificationType.CONNECTION_REQUEST,
        }),
      );
      expect(push.notifyConnectionRequest).toHaveBeenCalledWith(
        receiver,
        expect.objectContaining({ requestId: 'req-1', senderId: sender }),
      );
      expect(elapsed).toBeLessThanOrEqual(CONNECTION_NOTIFY_SLA_MS + 500);
    });

    it('rejects self-request', async () => {
      await expect(
        service.sendRequest(sender, { receiverId: sender, introMessage: 'x' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects when already connected', async () => {
      repo.userExists.mockResolvedValue(true);
      const [one, two] = canonicalPair(sender, receiver);
      repo.findProfessionalConnection.mockImplementation(async (a, b) =>
        a === one && b === two ? ({} as ProfessionalConnection) : null,
      );

      await expect(
        service.sendRequest(sender, { receiverId: receiver, introMessage: 'Hi' }),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects on 30-day cooldown after decline', async () => {
      repo.userExists.mockResolvedValue(true);
      repo.findProfessionalConnection.mockResolvedValue(null);
      repo.findPendingRequestBetween.mockResolvedValue(null);
      const recent = Object.assign(new ConnectionRequest(), {
        respondedAt: new Date(),
      });
      repo.findLatestDeclinedBetween.mockResolvedValue(recent);

      await expect(
        service.sendRequest(sender, { receiverId: receiver, introMessage: 'Again' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws when receiver missing', async () => {
      repo.userExists.mockImplementation(async (id) => id === sender);

      await expect(
        service.sendRequest(sender, { receiverId: receiver, introMessage: 'Hi' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws when sender missing', async () => {
      repo.userExists.mockImplementation(async (id) => id === receiver);

      await expect(
        service.sendRequest(sender, { receiverId: receiver, introMessage: 'Hi' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects duplicate pending request', async () => {
      repo.userExists.mockResolvedValue(true);
      repo.findProfessionalConnection.mockResolvedValue(null);
      repo.findPendingRequestBetween.mockResolvedValue(
        Object.assign(new ConnectionRequest(), { id: 'p' }),
      );

      await expect(
        service.sendRequest(sender, { receiverId: receiver, introMessage: 'Hi' }),
      ).rejects.toThrow(ConflictException);
    });

    it('allows new request after cooldown when decline is old', async () => {
      repo.userExists.mockResolvedValue(true);
      repo.findProfessionalConnection.mockResolvedValue(null);
      repo.findPendingRequestBetween.mockResolvedValue(null);
      const oldDecline = Object.assign(new ConnectionRequest(), {
        respondedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
      });
      repo.findLatestDeclinedBetween.mockResolvedValue(oldDecline);
      const saved = Object.assign(new ConnectionRequest(), {
        id: 'req-new',
        senderId: sender,
        receiverId: receiver,
        introMessage: 'Hi',
        status: ConnectionRequestStatus.PENDING,
        createdAt: new Date(),
        respondedAt: null,
      });
      repo.saveRequest.mockResolvedValue(saved);

      await service.sendRequest(sender, { receiverId: receiver, introMessage: 'Hi again' });
      expect(repo.saveRequest).toHaveBeenCalled();
    });

    it('truncates long intro in notification preview', async () => {
      repo.userExists.mockResolvedValue(true);
      repo.findProfessionalConnection.mockResolvedValue(null);
      repo.findPendingRequestBetween.mockResolvedValue(null);
      repo.findLatestDeclinedBetween.mockResolvedValue(null);
      const longIntro = `x`.repeat(150);
      const saved = Object.assign(new ConnectionRequest(), {
        id: 'req-1',
        senderId: sender,
        receiverId: receiver,
        introMessage: longIntro,
        status: ConnectionRequestStatus.PENDING,
        createdAt: new Date(),
        respondedAt: null,
      });
      repo.saveRequest.mockResolvedValue(saved);

      await service.sendRequest(sender, { receiverId: receiver, introMessage: longIntro });
      expect(notifications.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.stringMatching(/\.\.\.$/),
        }),
      );
    });

    it('warns when notification path exceeds SLA', async () => {
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValueOnce(1_000).mockReturnValueOnce(7_000);

      repo.userExists.mockResolvedValue(true);
      repo.findProfessionalConnection.mockResolvedValue(null);
      repo.findPendingRequestBetween.mockResolvedValue(null);
      repo.findLatestDeclinedBetween.mockResolvedValue(null);
      const saved = Object.assign(new ConnectionRequest(), {
        id: 'req-1',
        senderId: sender,
        receiverId: receiver,
        introMessage: 'Hi',
        status: ConnectionRequestStatus.PENDING,
        createdAt: new Date(),
        respondedAt: null,
      });
      repo.saveRequest.mockResolvedValue(saved);

      await service.sendRequest(sender, { receiverId: receiver, introMessage: 'Hi' });
      expect(warnSpy).toHaveBeenCalled();

      warnSpy.mockRestore();
      nowSpy.mockRestore();
    });
  });

  describe('acceptRequest', () => {
    it('creates professional connection and refreshes mutual counts', async () => {
      const req = Object.assign(new ConnectionRequest(), {
        id: 'r1',
        senderId: sender,
        receiverId: receiver,
        status: ConnectionRequestStatus.PENDING,
      });
      repo.findConnectionRequestById.mockResolvedValue(req);
      const [one, two] = canonicalPair(sender, receiver);
      const persisted = Object.assign(new ProfessionalConnection(), {
        id: 'c1',
        userOneId: one,
        userTwoId: two,
        connectedAt: new Date(),
        mutualCount: 2,
      });
      repo.findProfessionalConnection
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(persisted);
      repo.countMutualProfessionals.mockResolvedValue(2);
      repo.saveConnection.mockResolvedValue(persisted);
      repo.refreshMutualCountsForUsers.mockResolvedValue(undefined);
      repo.saveRequest.mockImplementation(async (r) => r);

      const out = await service.acceptRequest(receiver, 'r1');
      expect(out.peerUserId).toBe(sender);
      expect(out.mutualCount).toBe(2);
      expect(repo.refreshMutualCountsForUsers).toHaveBeenCalledWith([sender, receiver]);
    });

    it('forbids non-receiver', async () => {
      repo.findConnectionRequestById.mockResolvedValue(
        Object.assign(new ConnectionRequest(), {
          senderId: sender,
          receiverId: receiver,
          status: ConnectionRequestStatus.PENDING,
        }),
      );

      await expect(service.acceptRequest(third, 'r1')).rejects.toThrow(ForbiddenException);
    });

    it('throws when request not found', async () => {
      repo.findConnectionRequestById.mockResolvedValue(null);
      await expect(service.acceptRequest(receiver, 'missing')).rejects.toThrow(NotFoundException);
    });

    it('throws when request not pending', async () => {
      repo.findConnectionRequestById.mockResolvedValue(
        Object.assign(new ConnectionRequest(), {
          senderId: sender,
          receiverId: receiver,
          status: ConnectionRequestStatus.DECLINED,
        }),
      );
      await expect(service.acceptRequest(receiver, 'r1')).rejects.toThrow(BadRequestException);
    });

    it('throws when already connected at accept time', async () => {
      const req = Object.assign(new ConnectionRequest(), {
        id: 'r1',
        senderId: sender,
        receiverId: receiver,
        status: ConnectionRequestStatus.PENDING,
      });
      repo.findConnectionRequestById.mockResolvedValue(req);
      repo.findProfessionalConnection.mockResolvedValue({} as ProfessionalConnection);
      await expect(service.acceptRequest(receiver, 'r1')).rejects.toThrow(ConflictException);
    });

    it('uses savedConn when reload returns null', async () => {
      const req = Object.assign(new ConnectionRequest(), {
        id: 'r1',
        senderId: sender,
        receiverId: receiver,
        status: ConnectionRequestStatus.PENDING,
      });
      repo.findConnectionRequestById.mockResolvedValue(req);
      const [one, two] = canonicalPair(sender, receiver);
      const savedConn = Object.assign(new ProfessionalConnection(), {
        id: 'c1',
        userOneId: one,
        userTwoId: two,
        connectedAt: new Date(),
        mutualCount: 0,
      });
      repo.findProfessionalConnection.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      repo.countMutualProfessionals.mockResolvedValue(0);
      repo.saveConnection.mockResolvedValue(savedConn);
      repo.refreshMutualCountsForUsers.mockResolvedValue(undefined);
      repo.saveRequest.mockImplementation(async (r) => r);

      const out = await service.acceptRequest(receiver, 'r1');
      expect(out.id).toBe('c1');
    });
  });

  describe('declineRequest', () => {
    it('marks declined with respondedAt', async () => {
      const req = Object.assign(new ConnectionRequest(), {
        id: 'r1',
        senderId: sender,
        receiverId: receiver,
        status: ConnectionRequestStatus.PENDING,
        createdAt: new Date('2024-01-01'),
        introMessage: 'hi',
      });
      repo.findConnectionRequestById.mockResolvedValue(req);
      repo.saveRequest.mockImplementation(async (r) => r);

      const out = await service.declineRequest(receiver, 'r1');
      expect(out.status).toBe(ConnectionRequestStatus.DECLINED);
      expect(req.respondedAt).toBeInstanceOf(Date);
    });

    it('throws when not found', async () => {
      repo.findConnectionRequestById.mockResolvedValue(null);
      await expect(service.declineRequest(receiver, 'x')).rejects.toThrow(NotFoundException);
    });

    it('forbids non-receiver', async () => {
      repo.findConnectionRequestById.mockResolvedValue(
        Object.assign(new ConnectionRequest(), {
          senderId: sender,
          receiverId: receiver,
          status: ConnectionRequestStatus.PENDING,
        }),
      );
      await expect(service.declineRequest(third, 'r1')).rejects.toThrow(ForbiddenException);
    });

    it('rejects non-pending', async () => {
      repo.findConnectionRequestById.mockResolvedValue(
        Object.assign(new ConnectionRequest(), {
          senderId: sender,
          receiverId: receiver,
          status: ConnectionRequestStatus.ACCEPTED,
        }),
      );
      await expect(service.declineRequest(receiver, 'r1')).rejects.toThrow(BadRequestException);
    });
  });

  describe('withdrawRequest', () => {
    it('allows sender only', async () => {
      const req = Object.assign(new ConnectionRequest(), {
        id: 'r1',
        senderId: sender,
        receiverId: receiver,
        status: ConnectionRequestStatus.PENDING,
        createdAt: new Date('2024-01-01'),
        introMessage: 'hi',
      });
      repo.findConnectionRequestById.mockResolvedValue(req);
      repo.saveRequest.mockImplementation(async (r) => r);

      const out = await service.withdrawRequest(sender, 'r1');
      expect(out.status).toBe(ConnectionRequestStatus.WITHDRAWN);
    });

    it('forbids non-sender', async () => {
      repo.findConnectionRequestById.mockResolvedValue(
        Object.assign(new ConnectionRequest(), {
          senderId: sender,
          receiverId: receiver,
          status: ConnectionRequestStatus.PENDING,
        }),
      );
      await expect(service.withdrawRequest(receiver, 'r1')).rejects.toThrow(ForbiddenException);
    });

    it('throws when not found', async () => {
      repo.findConnectionRequestById.mockResolvedValue(null);
      await expect(service.withdrawRequest(sender, 'x')).rejects.toThrow(NotFoundException);
    });

    it('rejects non-pending', async () => {
      repo.findConnectionRequestById.mockResolvedValue(
        Object.assign(new ConnectionRequest(), {
          senderId: sender,
          receiverId: receiver,
          status: ConnectionRequestStatus.ACCEPTED,
        }),
      );
      await expect(service.withdrawRequest(sender, 'r1')).rejects.toThrow(BadRequestException);
    });
  });

  describe('getConnections', () => {
    it('sorts by mutualCount desc', async () => {
      const [a, b] = canonicalPair(sender, third);
      const [x, y] = canonicalPair(sender, receiver);
      const rows = [
        Object.assign(new ProfessionalConnection(), {
          id: '1',
          userOneId: x,
          userTwoId: y,
          connectedAt: new Date('2020-01-01'),
          mutualCount: 1,
        }),
        Object.assign(new ProfessionalConnection(), {
          id: '2',
          userOneId: a,
          userTwoId: b,
          connectedAt: new Date('2021-01-01'),
          mutualCount: 5,
        }),
      ];
      repo.findAllConnectionsForUser.mockResolvedValue(rows);

      const out = await service.getConnections(sender, {
        sortBy: ConnectionListSortField.MUTUAL_COUNT,
        order: 'desc',
      });
      expect(out[0].mutualCount).toBe(5);
      expect(out[1].mutualCount).toBe(1);
    });

    it('sorts by connectedAt asc', async () => {
      const [sr1, sr2] = canonicalPair(sender, receiver);
      const [st1, st2] = canonicalPair(sender, third);
      const rows = [
        Object.assign(new ProfessionalConnection(), {
          id: '1',
          userOneId: sr1,
          userTwoId: sr2,
          connectedAt: new Date('2021-01-01'),
          mutualCount: 1,
        }),
        Object.assign(new ProfessionalConnection(), {
          id: '2',
          userOneId: st1,
          userTwoId: st2,
          connectedAt: new Date('2020-01-01'),
          mutualCount: 1,
        }),
      ];
      repo.findAllConnectionsForUser.mockResolvedValue(rows);

      const out = await service.getConnections(sender, {
        sortBy: ConnectionListSortField.CONNECTED_AT,
        order: 'asc',
      });
      expect(new Date(out[0].connectedAt).getTime()).toBeLessThan(
        new Date(out[1].connectedAt).getTime(),
      );
    });
  });

  describe('getConnectionRequests', () => {
    it('defaults to incoming direction', async () => {
      repo.listRequestsForUser.mockResolvedValue([]);
      await service.getConnectionRequests(receiver, {});
      expect(repo.listRequestsForUser).toHaveBeenCalledWith(
        receiver,
        ConnectionRequestDirection.INCOMING,
      );
    });
  });

  describe('getMutualConnections', () => {
    it('returns ids from repository when edge exists', async () => {
      const [one, two] = canonicalPair(sender, receiver);
      repo.findProfessionalConnection.mockResolvedValue(
        Object.assign(new ProfessionalConnection(), { userOneId: one, userTwoId: two }),
      );
      repo.listMutualProfessionalUserIds.mockResolvedValue([third]);

      const ids = await service.getMutualConnections(sender, receiver);
      expect(ids).toEqual([third]);
    });

    it('rejects when other is self', async () => {
      await expect(service.getMutualConnections(sender, sender)).rejects.toThrow(BadRequestException);
    });

    it('rejects when not connected', async () => {
      repo.findProfessionalConnection.mockResolvedValue(null);
      await expect(service.getMutualConnections(sender, receiver)).rejects.toThrow(BadRequestException);
    });
  });

  describe('getConnectionCount', () => {
    it('returns row count', async () => {
      repo.findAllConnectionsForUser.mockResolvedValue([{} as ProfessionalConnection, {} as ProfessionalConnection]);
      await expect(service.getConnectionCount(sender)).resolves.toBe(2);
    });
  });

  describe('removeConnection', () => {
    it('deletes and refreshes mutual counts', async () => {
      const [one, two] = canonicalPair(sender, receiver);
      repo.findProfessionalConnection.mockResolvedValue(
        Object.assign(new ProfessionalConnection(), { userOneId: one, userTwoId: two }),
      );

      await service.removeConnection(sender, receiver);
      expect(repo.deleteProfessionalConnection).toHaveBeenCalledWith(one, two);
      expect(repo.refreshMutualCountsForUsers).toHaveBeenCalledWith([sender, receiver]);
    });

    it('rejects when peer is self', async () => {
      await expect(service.removeConnection(sender, sender)).rejects.toThrow(BadRequestException);
    });

    it('throws when no connection', async () => {
      repo.findProfessionalConnection.mockResolvedValue(null);
      await expect(service.removeConnection(sender, receiver)).rejects.toThrow(NotFoundException);
    });
  });
});
