import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { ConnectionsRepository } from './connections.repository';
import { ConnectionRequestDirection } from './dto/connection.dto';
import { ConnectionRequest, ConnectionRequestStatus } from './entities/connection-request.entity';
import { ProfessionalConnection } from './entities/professional-connection.entity';

describe('ConnectionsRepository', () => {
  let repo: ConnectionsRepository;
  let reqQb: {
    where: jest.Mock;
    orderBy: jest.Mock;
    take: jest.Mock;
    getMany: jest.Mock;
  };
  let connQb: { where: jest.Mock; getMany: jest.Mock };
  let requestsRepo: jest.Mocked<Pick<Repository<ConnectionRequest>, 'findOne' | 'save' | 'createQueryBuilder'>>;
  let connectionsRepo: jest.Mocked<
    Pick<
      Repository<ProfessionalConnection>,
      'findOne' | 'save' | 'delete' | 'createQueryBuilder' | 'update'
    >
  >;
  let usersRepo: jest.Mocked<Pick<Repository<User>, 'exist'>>;
  let dataSource: { query: jest.Mock };

  const uid = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

  beforeEach(async () => {
    reqQb = {
      where: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
    };
    connQb = {
      where: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
    };

    requestsRepo = {
      findOne: jest.fn(),
      save: jest.fn(),
      createQueryBuilder: jest.fn().mockReturnValue(reqQb),
    };

    connectionsRepo = {
      findOne: jest.fn(),
      save: jest.fn(),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      createQueryBuilder: jest.fn().mockReturnValue(connQb),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    usersRepo = { exist: jest.fn() };
    dataSource = { query: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ConnectionsRepository,
        { provide: getRepositoryToken(ConnectionRequest), useValue: requestsRepo },
        { provide: getRepositoryToken(ProfessionalConnection), useValue: connectionsRepo },
        { provide: getRepositoryToken(User), useValue: usersRepo },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();

    repo = module.get(ConnectionsRepository);
  });

  it('userExists delegates to users.exist', async () => {
    usersRepo.exist.mockResolvedValue(true);
    await expect(repo.userExists(uid)).resolves.toBe(true);
    expect(usersRepo.exist).toHaveBeenCalledWith({ where: { id: uid } });
  });

  it('findPendingRequestBetween uses PENDING filter', async () => {
    requestsRepo.findOne.mockResolvedValue(null);
    await repo.findPendingRequestBetween('a', 'b');
    expect(requestsRepo.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: ConnectionRequestStatus.PENDING }),
      }),
    );
  });

  it('listRequestsForUser applies incoming filter', async () => {
    await repo.listRequestsForUser(uid, ConnectionRequestDirection.INCOMING);
    expect(reqQb.where).toHaveBeenCalledWith('r.receiverId = :uid', { uid });
  });

  it('listRequestsForUser applies outgoing filter', async () => {
    await repo.listRequestsForUser(uid, ConnectionRequestDirection.OUTGOING);
    expect(reqQb.where).toHaveBeenCalledWith('r.senderId = :uid', { uid });
  });

  it('listRequestsForUser applies all filter', async () => {
    await repo.listRequestsForUser(uid, ConnectionRequestDirection.ALL);
    expect(reqQb.where).toHaveBeenCalledWith('(r.receiverId = :uid OR r.senderId = :uid)', { uid });
  });

  it('countMutualProfessionals parses query result', async () => {
    dataSource.query.mockResolvedValue([{ c: '4' }]);
    await expect(repo.countMutualProfessionals('a', 'b')).resolves.toBe(4);
  });

  it('countMutualProfessionals returns 0 when empty', async () => {
    dataSource.query.mockResolvedValue([]);
    await expect(repo.countMutualProfessionals('a', 'b')).resolves.toBe(0);
  });

  it('listMutualProfessionalUserIds maps rows', async () => {
    dataSource.query.mockResolvedValue([{ nid: 'x' }, { nid: 'y' }]);
    await expect(repo.listMutualProfessionalUserIds('a', 'b')).resolves.toEqual(['x', 'y']);
  });

  it('refreshMutualCountsForUsers updates each edge', async () => {
    const row = Object.assign(new ProfessionalConnection(), {
      id: 'c1',
      userOneId: uid,
      userTwoId: 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380b22',
    });
    connQb.getMany.mockResolvedValueOnce([row]);
    dataSource.query.mockResolvedValue([{ c: '2' }]);

    await repo.refreshMutualCountsForUsers([uid]);

    expect(connectionsRepo.update).toHaveBeenCalledWith({ id: 'c1' }, { mutualCount: 2 });
  });

  it('deleteProfessionalConnection calls connections.delete', async () => {
    await repo.deleteProfessionalConnection('a', 'b');
    expect(connectionsRepo.delete).toHaveBeenCalledWith({ userOneId: 'a', userTwoId: 'b' });
  });

  it('findAllConnectionsForUser uses query builder', async () => {
    connQb.getMany.mockResolvedValueOnce([]);
    await repo.findAllConnectionsForUser(uid);
    expect(connQb.where).toHaveBeenCalledWith('c.userOneId = :uid OR c.userTwoId = :uid', { uid: uid });
  });
});
