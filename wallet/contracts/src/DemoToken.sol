// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Local-devnet ERC-20 with the misbehaviours the buy-any-token safety
/// checks must catch. Never deploy outside a throwaway chain.
///   mode 0: normal token
///   mode 1: honeypot: anyone may buy, but transfers INTO a registered pool
///           (i.e. sells) revert unless the sender is exempt
///   mode 2: buy tax: `taxBps` of every transfer OUT of a registered pool goes
///           to the owner, so buyers receive less than the pool quoted
contract DemoToken {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    address public immutable owner;
    uint8 public immutable mode;
    uint16 public immutable taxBps;
    mapping(address => bool) public exempt;
    mapping(address => bool) public isPool;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor(string memory name_, string memory symbol_, uint8 mode_, uint16 taxBps_, uint256 supply) {
        require(mode_ <= 2, "mode");
        require(taxBps_ <= 5_000, "tax");
        name = name_;
        symbol = symbol_;
        owner = msg.sender;
        mode = mode_;
        taxBps = taxBps_;
        exempt[msg.sender] = true;
        totalSupply = supply;
        balanceOf[msg.sender] = supply;
        emit Transfer(address(0), msg.sender, supply);
    }

    function setPool(address pool, bool value) external {
        require(msg.sender == owner, "owner");
        isPool[pool] = value;
    }

    function setExempt(address who, bool value) external {
        require(msg.sender == owner, "owner");
        exempt[who] = value;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= amount, "allowance");
            allowance[from][msg.sender] = allowed - amount;
        }
        _transfer(from, to, amount);
        return true;
    }

    function _transfer(address from, address to, uint256 amount) private {
        if (mode == 1 && isPool[to] && !exempt[from]) revert("DemoToken: sells are disabled");
        require(balanceOf[from] >= amount, "balance");
        uint256 fee = mode == 2 && isPool[from] && !exempt[to] ? (amount * taxBps) / 10_000 : 0;
        balanceOf[from] -= amount;
        balanceOf[to] += amount - fee;
        emit Transfer(from, to, amount - fee);
        if (fee > 0) {
            balanceOf[owner] += fee;
            emit Transfer(from, owner, fee);
        }
    }
}
