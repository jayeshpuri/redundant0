// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Local-devnet Chainlink AggregatorV3 stand-in (for chains without a
/// real feed). Same read interface the wallet uses on real networks.
contract MockAggregator {
    uint8 public immutable decimals;
    string public description;
    address public immutable owner;
    int256 private answer;
    uint256 private updatedAt;
    uint80 private roundId;

    constructor(uint8 decimals_, string memory description_, int256 answer_) {
        decimals = decimals_;
        description = description_;
        owner = msg.sender;
        _set(answer_, block.timestamp);
    }

    function setAnswer(int256 answer_) external {
        require(msg.sender == owner, "owner");
        _set(answer_, block.timestamp);
    }

    /// Lets tests make the feed stale.
    function setUpdatedAt(uint256 updatedAt_) external {
        require(msg.sender == owner, "owner");
        updatedAt = updatedAt_;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (roundId, answer, updatedAt, updatedAt, roundId);
    }

    function _set(int256 answer_, uint256 at) private {
        roundId += 1;
        answer = answer_;
        updatedAt = at;
    }
}
