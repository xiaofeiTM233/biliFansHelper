# src/crypto.py
# hashlib 缺失的哈希算法纯 Python 实现：供心跳 client_sign 的 10/11 号规则使用
import hashlib

# 有限域乘法用到的乘数，逐个预计算成 256 项查找表避免每次循环做 GF 乘法
_GF_POLY = 0x11D
_MUL_TABLES: dict[int, list[int]] = {}


def _gf_mul(x: int, y: int) -> int:
    z = 0
    for i in reversed(range(8)):
        z <<= 1
        if z >= 0x100:
            z ^= _GF_POLY
        if (y >> i) & 1:
            z ^= x
    return z


def _mul_table(m: int) -> list[int]:
    if m not in _MUL_TABLES:
        _MUL_TABLES[m] = [_gf_mul(v, m) for v in range(256)]
    return _MUL_TABLES[m]


def _init_sbox() -> bytearray:
    # Whirlpool S 盒由 E/R 两个 4 位小盒轮换生成，无需维护 256 字节常量表
    e = [0x1, 0xB, 0x9, 0xC, 0xD, 0x6, 0xF, 0x3, 0xE, 0x8, 0x7, 0x4, 0xA, 0x2, 0x5, 0x0]
    r = [0x7, 0xC, 0xB, 0xD, 0xE, 0x4, 0x9, 0xF, 0x6, 0x3, 0x8, 0xA, 0x2, 0x5, 0x1, 0x0]
    e_inv = [0] * 16
    for i, v in enumerate(e):
        e_inv[v] = i
    sbox = bytearray(256)
    for i in range(256):
        left, right = e[i >> 4], e_inv[i & 0xF]
        temp = r[left ^ right]
        sbox[i] = (e[left ^ temp] << 4) | e_inv[right ^ temp]
    return sbox


_SBOX = _init_sbox()
_ROUND_CONSTANTS = [_SBOX[i * 8 : (i + 1) * 8] + b"\x00" * 56 for i in range(10)]
_MULTIPLIERS = (0x01, 0x09, 0x02, 0x05, 0x08, 0x01, 0x04, 0x01)


def _mix_rows(msg: bytes) -> bytes:
    # 行混合为循环矩阵乘法；乘数 1 直接取原字节，其余查预计算表
    t09, t02, t05, t08, t04 = (_mul_table(m) for m in (0x09, 0x02, 0x05, 0x08, 0x04))
    tables = (None, t09, t02, t05, t08, None, t04, None)
    out = bytearray(64)
    for row in range(8):
        base = row * 8
        for col in range(8):
            val = msg[base + col]
            for i in range(1, 8):
                src = msg[base + (col + i) % 8]
                # 乘数为 1 时直接取原字节，表位留空
                val ^= src if tables[i] is None else tables[i][src]
            out[base + col] = val
    return bytes(out)


def _shift_columns(msg: bytes) -> bytes:
    # 第 c 列按参考实现写到 (r+c) mod 8 行
    out = bytearray(64)
    for col in range(8):
        for row in range(8):
            out[(row + col) % 8 * 8 + col] = msg[row * 8 + col]
    return bytes(out)


def _rho(block: bytes) -> bytes:
    # 轮函数 rho = 字节代换 → 列移位 → 行混合
    block = bytes(_SBOX[b] for b in block)
    return _mix_rows(_shift_columns(block))


def whirlpool(message: bytes) -> bytes:
    # Miyaguchi-Preneel 结构：状态、明文块、密文块三者异或得到下一状态
    data = bytearray(message)
    bit_len = len(message) * 8
    data.append(0x80)
    while (len(data) + 32) % 64 != 0:
        data.append(0)
    data.extend(bit_len.to_bytes(32, "big"))

    state = b"\x00" * 64
    for offset in range(0, len(data), 64):
        block = bytes(data[offset : offset + 64])
        key = state
        work = bytes(x ^ y for x, y in zip(block, state))
        for rcon in _ROUND_CONSTANTS:
            key = bytes(x ^ y for x, y in zip(_rho(key), rcon))
            work = bytes(x ^ y for x, y in zip(_rho(work), key))
        state = bytes(x ^ y ^ z for x, y, z in zip(state, block, work))
    return state


def whirlpool_hex(data: bytes) -> str:
    return whirlpool(data).hex()


def ripemd160_hex(data: bytes) -> str:
    # OpenSSL 3 默认不启用 legacy provider 时 hashlib 无此算法，此时显式报错由上层降级
    return hashlib.new("ripemd160", data).hexdigest()
