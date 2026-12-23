// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// Stands in for EL1Read's status precompile at 0xe15. Tests set each word.
contract MockEL1Status {
    uint256 public state;
    uint256 public halted;
    uint256 public changedAt;
    uint256 public height;
    uint256 public timeMs;
    uint256 public blocksSinceUpdate;
    uint256 public ageMs;
    uint256 public last;

    function status()
        external
        view
        returns (uint256, uint256, uint256, uint256, uint256, uint256, uint256, uint256)
    {
        return (state, halted, changedAt, height, timeMs, blocksSinceUpdate, ageMs, last);
    }

    function setState(uint256 v) external {
        state = v;
    }

    function setHalted(uint256 v) external {
        halted = v;
    }

    function setHeight(uint256 v) external {
        height = v;
    }

    function setTimeMs(uint256 v) external {
        timeMs = v;
    }

    function setAgeMs(uint256 v) external {
        ageMs = v;
    }
}

/// Stands in for ArbSys at 0x64.
contract MockArbSys {
    uint256 public blockNumber;

    function arbBlockNumber() external view returns (uint256) {
        return blockNumber;
    }

    function setBlock(uint256 v) external {
        blockNumber = v;
    }
}

/// ERC-20 whose transfer returns nothing, like USDT.
contract NoReturnToken {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address to, uint256 amount) external {
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
    }
}

/// ERC-20 whose transfer returns false instead of reverting.
contract FalseToken {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address, uint256) external pure returns (bool) {
        return false;
    }
}
