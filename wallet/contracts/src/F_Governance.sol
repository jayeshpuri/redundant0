// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Throwaway governance mock for the local E2E security showcase.
/// Never deployed outside a disposable Anvil chain. It is placed at a fixed
/// address with hardhat_setCode, so it has no constructor dependencies.
contract F_Governance {
    uint256 public constant WEIGHT = 1_000_000;

    mapping(uint256 => mapping(address => bool)) public hasVoted;
    mapping(uint256 => uint256) public forVotes;
    mapping(uint256 => uint256) public againstVotes;
    mapping(uint256 => uint256) public abstainVotes;
    mapping(address => address) public delegates;

    /// Voting power of an account. An account that delegated away keeps none.
    function getVotes(address voter) external view returns (uint256) {
        return delegates[voter] == address(0) ? WEIGHT : 0;
    }

    /// Delegate this account's voting power for the whole governance season.
    function delegate(address to) external {
        require(to != address(0), "zero delegate");
        delegates[msg.sender] = to;
    }

    /// One-click revoke of a delegation.
    function revokeDelegation() external {
        delegates[msg.sender] = address(0);
    }

    function castVote(uint256 proposalId, uint8 support) external {
        require(delegates[msg.sender] == address(0), "delegated");
        require(!hasVoted[proposalId][msg.sender], "already voted");
        hasVoted[proposalId][msg.sender] = true;
        if (support == 1) forVotes[proposalId] += WEIGHT;
        else if (support == 0) againstVotes[proposalId] += WEIGHT;
        else abstainVotes[proposalId] += WEIGHT;
    }

    function proposalVotes(uint256 proposalId) external view returns (uint256, uint256, uint256) {
        return (forVotes[proposalId], againstVotes[proposalId], abstainVotes[proposalId]);
    }

    /// Multicall3-compatible batch entry point. The wallet decodes this
    /// selector as a batch and shows every inner call before signing.
    function aggregate3(Call[] calldata calls) external payable returns (bytes[] memory results) {
        results = new bytes[](calls.length);
        for (uint256 i = 0; i < calls.length; i++) {
            (bool ok, bytes memory data) = calls[i].target.call(calls[i].callData);
            if (!ok && !calls[i].allowFailure) revert("multicall failed");
            results[i] = data;
        }
    }

    struct Call {
        address target;
        bool allowFailure;
        bytes callData;
    }
}
