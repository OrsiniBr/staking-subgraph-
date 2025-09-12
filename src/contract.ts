import { BigInt, Address, Bytes } from "@graphprotocol/graph-ts";
import {
  EmergencyWithdrawn,
  OwnershipTransferred,
  Paused,
  RewardRateUpdated,
  RewardsClaimed,
  Staked,
  StakingInitialized,
  StakingPaused,
  StakingUnpaused,
  TokenRecovered,
  Unpaused,
  Withdrawn,
} from "../generated/Contract/Contract";
import {
  User,
  StakePosition,
  StakingContract,
  StakedEvent,
  WithdrawnEvent,
  EmergencyWithdrawnEvent,
  RewardsClaimedEvent,
  RewardRateUpdatedEvent,
  StakingInitializedEvent,
  StakingPausedEvent,
  StakingUnpausedEvent,
  TokenRecoveredEvent,
  OwnershipTransferredEvent,
  PausedEvent,
  UnpausedEvent,
} from "../generated/schema";

// Constants from your contract
const MIN_LOCK_DURATION = BigInt.fromI32(0); // Will be set from contract events

// Helper function to get or create user
function getOrCreateUser(address: Address): User {
  let user = User.load(address.toHexString());
  if (user == null) {
    user = new User(address.toHexString());
    user.address = address;
    user.totalStaked = BigInt.fromI32(0);
    user.totalWithdrawn = BigInt.fromI32(0);
    user.totalRewardsClaimed = BigInt.fromI32(0);
    user.stakeCount = BigInt.fromI32(0);
    user.firstStakeTimestamp = BigInt.fromI32(0);
    user.lastActivityTimestamp = BigInt.fromI32(0);
    user.save();
  }
  return user;
}

// Helper function to get or create staking contract
function getOrCreateStakingContract(address: Address): StakingContract {
  let contract = StakingContract.load(address.toHexString());
  if (contract == null) {
    contract = new StakingContract(address.toHexString());
    contract.address = address;
    contract.stakingToken = Bytes.empty();
    contract.totalStaked = BigInt.fromI32(0);
    contract.currentRewardRate = BigInt.fromI32(0);
    contract.totalUsers = BigInt.fromI32(0);
    contract.totalStakePositions = BigInt.fromI32(0);
    contract.initialApr = BigInt.fromI32(0);
    contract.minLockDuration = BigInt.fromI32(0);
    contract.aprReductionPerThousand = BigInt.fromI32(0);
    contract.emergencyWithdrawPenalty = BigInt.fromI32(0);
    contract.isPaused = false;
    contract.totalRewardsPaid = BigInt.fromI32(0);
    contract.totalEmergencyWithdrawals = BigInt.fromI32(0);
    contract.totalEmergencyPenalties = BigInt.fromI32(0);
    contract.initializationTimestamp = BigInt.fromI32(0);
    contract.lastUpdateTimestamp = BigInt.fromI32(0);
    contract.save();
  }
  return contract;
}

export function handleStaked(event: Staked): void {
  let user = getOrCreateUser(event.params.user);
  let contract = getOrCreateStakingContract(event.address);

  // Update user
  if (user.firstStakeTimestamp.equals(BigInt.fromI32(0))) {
    user.firstStakeTimestamp = event.params.timestamp;
    contract.totalUsers = contract.totalUsers.plus(BigInt.fromI32(1));
  }
  user.totalStaked = user.totalStaked.plus(event.params.amount);
  user.stakeCount = user.stakeCount.plus(BigInt.fromI32(1));
  user.lastActivityTimestamp = event.params.timestamp;

  // Create stake position
  let stakePositionId =
    event.params.user.toHexString() + "-" + user.stakeCount.toString();
  let stakePosition = new StakePosition(stakePositionId);
  stakePosition.user = user.id;
  stakePosition.amount = event.params.amount;
  stakePosition.stakeTimestamp = event.params.timestamp;
  // Unlock timestamp = stake timestamp + min lock duration (we'll set this from initialization)
  stakePosition.unlockTimestamp = event.params.timestamp.plus(
    contract.minLockDuration
  );
  stakePosition.isActive = true;
  stakePosition.withdrawnAt = BigInt.fromI32(0);
  stakePosition.emergencyWithdrawn = false;
  stakePosition.rewardRate = event.params.currentRewardRate;
  stakePosition.lastRewardCalculation = event.params.timestamp;
  stakePosition.accumulatedRewards = BigInt.fromI32(0);

  // Update contract
  contract.totalStaked = event.params.newTotalStaked;
  contract.currentRewardRate = event.params.currentRewardRate;
  contract.totalStakePositions = contract.totalStakePositions.plus(
    BigInt.fromI32(1)
  );
  contract.lastUpdateTimestamp = event.params.timestamp;

  // Save entities
  user.save();
  stakePosition.save();
  contract.save();

  // Create historical event
  let stakedEvent = new StakedEvent(
    event.transaction.hash.concatI32(event.logIndex.toI32())
  );
  stakedEvent.user = event.params.user;
  stakedEvent.amount = event.params.amount;
  stakedEvent.timestamp = event.params.timestamp;
  stakedEvent.newTotalStaked = event.params.newTotalStaked;
  stakedEvent.currentRewardRate = event.params.currentRewardRate;
  stakedEvent.blockNumber = event.block.number;
  stakedEvent.blockTimestamp = event.block.timestamp;
  stakedEvent.transactionHash = event.transaction.hash;
  stakedEvent.save();
}

export function handleWithdrawn(event: Withdrawn): void {
  let user = getOrCreateUser(event.params.user);
  let contract = getOrCreateStakingContract(event.address);

  // Update user
  user.totalWithdrawn = user.totalWithdrawn.plus(event.params.amount);
  user.lastActivityTimestamp = event.params.timestamp;

  // Find and update the most recent active stake position (FIFO)
  // In a more complex implementation, you might want to track which specific position is withdrawn
  let remainingAmount = event.params.amount;
  for (let i = 0; i < user.stakeCount.toI32(); i++) {
    let stakePositionId =
      event.params.user.toHexString() + "-" + BigInt.fromI32(i + 1).toString();
    let stakePosition = StakePosition.load(stakePositionId);

    if (
      stakePosition != null &&
      stakePosition.isActive &&
      remainingAmount.gt(BigInt.fromI32(0))
    ) {
      if (stakePosition.amount.le(remainingAmount)) {
        // Full withdrawal of this position
        remainingAmount = remainingAmount.minus(stakePosition.amount);
        stakePosition.isActive = false;
        stakePosition.withdrawnAt = event.params.timestamp;
        stakePosition.save();
      } else {
        // Partial withdrawal
        stakePosition.amount = stakePosition.amount.minus(remainingAmount);
        remainingAmount = BigInt.fromI32(0);
        stakePosition.save();
      }
    }
  }

  // Update contract
  contract.totalStaked = event.params.newTotalStaked;
  contract.currentRewardRate = event.params.currentRewardRate;
  contract.lastUpdateTimestamp = event.params.timestamp;

  // Save entities
  user.save();
  contract.save();

  // Create historical event
  let withdrawnEvent = new WithdrawnEvent(
    event.transaction.hash.concatI32(event.logIndex.toI32())
  );
  withdrawnEvent.user = event.params.user;
  withdrawnEvent.amount = event.params.amount;
  withdrawnEvent.timestamp = event.params.timestamp;
  withdrawnEvent.newTotalStaked = event.params.newTotalStaked;
  withdrawnEvent.currentRewardRate = event.params.currentRewardRate;
  withdrawnEvent.rewardsAccrued = event.params.rewardsAccrued;
  withdrawnEvent.blockNumber = event.block.number;
  withdrawnEvent.blockTimestamp = event.block.timestamp;
  withdrawnEvent.transactionHash = event.transaction.hash;
  withdrawnEvent.save();
}

export function handleEmergencyWithdrawn(event: EmergencyWithdrawn): void {
  let user = getOrCreateUser(event.params.user);
  let contract = getOrCreateStakingContract(event.address);

  // Update user - mark all positions as emergency withdrawn
  user.totalWithdrawn = user.totalWithdrawn.plus(event.params.amount);
  user.lastActivityTimestamp = event.params.timestamp;

  // Mark all active stake positions as emergency withdrawn
  for (let i = 0; i < user.stakeCount.toI32(); i++) {
    let stakePositionId =
      event.params.user.toHexString() + "-" + BigInt.fromI32(i + 1).toString();
    let stakePosition = StakePosition.load(stakePositionId);

    if (stakePosition != null && stakePosition.isActive) {
      stakePosition.isActive = false;
      stakePosition.emergencyWithdrawn = true;
      stakePosition.withdrawnAt = event.params.timestamp;
      stakePosition.save();
    }
  }

  // Update contract
  contract.totalStaked = event.params.newTotalStaked;
  contract.totalEmergencyWithdrawals = contract.totalEmergencyWithdrawals.plus(
    BigInt.fromI32(1)
  );
  contract.totalEmergencyPenalties = contract.totalEmergencyPenalties.plus(
    event.params.penalty
  );
  contract.lastUpdateTimestamp = event.params.timestamp;

  // Save entities
  user.save();
  contract.save();

  // Create historical event
  let emergencyEvent = new EmergencyWithdrawnEvent(
    event.transaction.hash.concatI32(event.logIndex.toI32())
  );
  emergencyEvent.user = event.params.user;
  emergencyEvent.amount = event.params.amount;
  emergencyEvent.penalty = event.params.penalty;
  emergencyEvent.timestamp = event.params.timestamp;
  emergencyEvent.newTotalStaked = event.params.newTotalStaked;
  emergencyEvent.blockNumber = event.block.number;
  emergencyEvent.blockTimestamp = event.block.timestamp;
  emergencyEvent.transactionHash = event.transaction.hash;
  emergencyEvent.save();
}

export function handleRewardsClaimed(event: RewardsClaimed): void {
  let user = getOrCreateUser(event.params.user);
  let contract = getOrCreateStakingContract(event.address);

  // Update user
  user.totalRewardsClaimed = user.totalRewardsClaimed.plus(event.params.amount);
  user.lastActivityTimestamp = event.params.timestamp;

  // Update contract
  contract.totalRewardsPaid = contract.totalRewardsPaid.plus(
    event.params.amount
  );
  contract.lastUpdateTimestamp = event.params.timestamp;

  // Save entities
  user.save();
  contract.save();

  // Create historical event
  let rewardsEvent = new RewardsClaimedEvent(
    event.transaction.hash.concatI32(event.logIndex.toI32())
  );
  rewardsEvent.user = event.params.user;
  rewardsEvent.amount = event.params.amount;
  rewardsEvent.timestamp = event.params.timestamp;
  rewardsEvent.newPendingRewards = event.params.newPendingRewards;
  rewardsEvent.totalStaked = event.params.totalStaked;
  rewardsEvent.blockNumber = event.block.number;
  rewardsEvent.blockTimestamp = event.block.timestamp;
  rewardsEvent.transactionHash = event.transaction.hash;
  rewardsEvent.save();
}

export function handleRewardRateUpdated(event: RewardRateUpdated): void {
  let contract = getOrCreateStakingContract(event.address);

  // Update contract
  contract.currentRewardRate = event.params.newRate;
  contract.lastUpdateTimestamp = event.params.timestamp;
  contract.save();

  // Create historical event
  let rateEvent = new RewardRateUpdatedEvent(
    event.transaction.hash.concatI32(event.logIndex.toI32())
  );
  rateEvent.oldRate = event.params.oldRate;
  rateEvent.newRate = event.params.newRate;
  rateEvent.timestamp = event.params.timestamp;
  rateEvent.totalStaked = event.params.totalStaked;
  rateEvent.blockNumber = event.block.number;
  rateEvent.blockTimestamp = event.block.timestamp;
  rateEvent.transactionHash = event.transaction.hash;
  rateEvent.save();
}

export function handleStakingInitialized(event: StakingInitialized): void {
  let contract = getOrCreateStakingContract(event.address);

  // Initialize contract with deployment parameters
  contract.stakingToken = event.params.stakingToken;
  contract.initialApr = event.params.initialRewardRate;
  contract.currentRewardRate = event.params.initialRewardRate;
  contract.initializationTimestamp = event.params.timestamp;
  contract.lastUpdateTimestamp = event.params.timestamp;

  // Set some reasonable defaults - you might want to get these from contract calls
  contract.minLockDuration = BigInt.fromI32(86400); // 1 day in seconds - adjust as needed
  contract.aprReductionPerThousand = BigInt.fromI32(1); // adjust as needed
  contract.emergencyWithdrawPenalty = BigInt.fromI32(10); // 10% - adjust as needed

  contract.save();

  // Create historical event
  let initEvent = new StakingInitializedEvent(
    event.transaction.hash.concatI32(event.logIndex.toI32())
  );
  initEvent.stakingToken = event.params.stakingToken;
  initEvent.initialRewardRate = event.params.initialRewardRate;
  initEvent.timestamp = event.params.timestamp;
  initEvent.blockNumber = event.block.number;
  initEvent.blockTimestamp = event.block.timestamp;
  initEvent.transactionHash = event.transaction.hash;
  initEvent.save();
}

export function handleStakingPaused(event: StakingPaused): void {
  let contract = getOrCreateStakingContract(event.address);
  contract.isPaused = true;
  contract.lastUpdateTimestamp = event.params.timestamp;
  contract.save();

  // Create historical event
  let pausedEvent = new StakingPausedEvent(
    event.transaction.hash.concatI32(event.logIndex.toI32())
  );
  pausedEvent.timestamp = event.params.timestamp;
  pausedEvent.blockNumber = event.block.number;
  pausedEvent.blockTimestamp = event.block.timestamp;
  pausedEvent.transactionHash = event.transaction.hash;
  pausedEvent.save();
}

export function handleStakingUnpaused(event: StakingUnpaused): void {
  let contract = getOrCreateStakingContract(event.address);
  contract.isPaused = false;
  contract.lastUpdateTimestamp = event.params.timestamp;
  contract.save();

  // Create historical event
  let unpausedEvent = new StakingUnpausedEvent(
    event.transaction.hash.concatI32(event.logIndex.toI32())
  );
  unpausedEvent.timestamp = event.params.timestamp;
  unpausedEvent.blockNumber = event.block.number;
  unpausedEvent.blockTimestamp = event.block.timestamp;
  unpausedEvent.transactionHash = event.transaction.hash;
  unpausedEvent.save();
}

export function handleTokenRecovered(event: TokenRecovered): void {
  // Create historical event
  let recoveryEvent = new TokenRecoveredEvent(
    event.transaction.hash.concatI32(event.logIndex.toI32())
  );
  recoveryEvent.token = event.params.token;
  recoveryEvent.amount = event.params.amount;
  recoveryEvent.timestamp = event.params.timestamp;
  recoveryEvent.blockNumber = event.block.number;
  recoveryEvent.blockTimestamp = event.block.timestamp;
  recoveryEvent.transactionHash = event.transaction.hash;
  recoveryEvent.save();
}

export function handleOwnershipTransferred(event: OwnershipTransferred): void {
  // Create historical event
  let transferEvent = new OwnershipTransferredEvent(
    event.transaction.hash.concatI32(event.logIndex.toI32())
  );
  transferEvent.previousOwner = event.params.previousOwner;
  transferEvent.newOwner = event.params.newOwner;
  transferEvent.blockNumber = event.block.number;
  transferEvent.blockTimestamp = event.block.timestamp;
  transferEvent.transactionHash = event.transaction.hash;
  transferEvent.save();
}

export function handlePaused(event: Paused): void {
  let contract = getOrCreateStakingContract(event.address);
  contract.isPaused = true;
  contract.save();

  // Create historical event
  let pausedEvent = new PausedEvent(
    event.transaction.hash.concatI32(event.logIndex.toI32())
  );
  pausedEvent.account = event.params.account;
  pausedEvent.blockNumber = event.block.number;
  pausedEvent.blockTimestamp = event.block.timestamp;
  pausedEvent.transactionHash = event.transaction.hash;
  pausedEvent.save();
}

export function handleUnpaused(event: Unpaused): void {
  let contract = getOrCreateStakingContract(event.address);
  contract.isPaused = false;
  contract.save();

  // Create historical event
  let unpausedEvent = new UnpausedEvent(
    event.transaction.hash.concatI32(event.logIndex.toI32())
  );
  unpausedEvent.account = event.params.account;
  unpausedEvent.blockNumber = event.block.number;
  unpausedEvent.blockTimestamp = event.block.timestamp;
  unpausedEvent.transactionHash = event.transaction.hash;
  unpausedEvent.save();
}
