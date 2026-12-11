"""Bounded static metadata inspection for the frozen native PyYAML member.

No binary extraction, loader invocation, disassembly or execution. Direct
dependencies and selected symbols are observations, not proof of provenance.
"""
from __future__ import annotations

import re
import struct

ELF_LIMIT = 8 * 1024 * 1024
ELF_HEADER = struct.Struct("<16sHHIQQQIHHHHHH")
SECTION = struct.Struct("<IIQQQQIIQQ")
SYMBOL = struct.Struct("<IBBHQQ")
DYNAMIC = struct.Struct("<qQ")
YAML_SYMBOLS = frozenset(("yaml_get_version", "yaml_get_version_string",
                          "yaml_parser_initialize", "yaml_emitter_initialize"))


def inspect_elf_metadata(raw: bytes) -> dict:
    if not ELF_HEADER.size <= len(raw) <= ELF_LIMIT:
        raise ValueError("Native ELF size outside inspection budget")
    (ident, kind, machine, version, _, _, shoff, _, ehsize, _, _,
     shentsize, shnum, _) = ELF_HEADER.unpack_from(raw)
    if (ident[:7] != b"\x7fELF\x02\x01\x01" or (kind, machine, version) != (3, 62, 1)
            or ehsize != ELF_HEADER.size or shentsize != SECTION.size
            or not 1 <= shnum <= 4096 or shoff < ehsize
            or shoff + shnum * shentsize > len(raw)):
        raise ValueError("Unsupported or malformed ELF64 shared-object metadata")
    sections = [SECTION.unpack_from(raw, shoff + i * shentsize) for i in range(shnum)]
    for section in sections:
        _, stype, _, _, offset, size, _, _, _, _ = section
        if stype != 8 and (offset > len(raw) or size > len(raw) - offset):
            raise ValueError("ELF section outside file")

    def linked_strings(section):
        link = section[6]
        if not 0 < link < len(sections) or sections[link][1] != 3:
            raise ValueError("Invalid ELF string-table link")
        offset, size = sections[link][4:6]
        return raw[offset:offset + size]

    def string_at(strings, offset):
        if offset >= len(strings):
            raise ValueError("Invalid ELF string offset")
        end = strings.find(b"\0", offset, min(offset + 257, len(strings)))
        if end < 0:
            raise ValueError("Missing bounded ELF string terminator")
        return strings[offset:end]

    needed, defined, undefined = [], set(), set()
    dynamic_count, dynsym_count = 0, 0
    for section in sections:
        _, stype, _, _, offset, size, _, _, _, entsize = section
        if stype not in (2, 6, 11):
            continue
        codec = DYNAMIC if stype == 6 else SYMBOL
        if entsize != codec.size or not size or size % entsize:
            raise ValueError("Invalid ELF table entry size")
        strings = linked_strings(section)
        records = codec.iter_unpack(raw[offset:offset + size])
        if stype == 6:
            dynamic_count += 1
            terminated = False
            for tag, value in records:
                if tag == 0:
                    terminated = True
                    break
                if tag == 1:
                    name = string_at(strings, value).decode("ascii")
                    if not re.fullmatch(r"[A-Za-z0-9_.+-]{1,255}", name):
                        raise ValueError("Unexpected ELF needed-library name")
                    needed.append(name)
            if not terminated:
                raise ValueError("Unterminated ELF dynamic table")
            continue
        dynsym_count += int(stype == 11)
        # Only record the small, fixed public libyaml symbol set. Other symbols
        # may be long (e.g. compiler-generated names) and are not exported.
        encoded = {name.encode("ascii"): name for name in YAML_SYMBOLS}
        for name_offset, info, _, index, _, _ in records:
            if name_offset >= len(strings):
                raise ValueError("Invalid ELF symbol name offset")
            if (info & 15) not in (0, 2):
                continue
            for key, name in encoded.items():
                if strings.startswith(key + b"\0", name_offset):
                    if index == 0:
                        undefined.add(name)
                    elif 0 < index < len(sections) and sections[index][2] & 4:
                        defined.add(name)
    if dynamic_count != 1 or dynsym_count != 1:
        raise ValueError("Missing or ambiguous ELF dynamic metadata")
    return {"format": "ELF64_X86_64_SHARED_OBJECT",
            "directNeededLibraries": needed,
            "selectedLibyamlDefinedSymbols": sorted(defined),
            "selectedLibyamlUndefinedSymbols": sorted(undefined),
            "directLibyamlNeeded": any(re.fullmatch(r"libyaml(?:-[A-Za-z0-9_.+-]+)?\.so(?:\.[0-9]+)*", name)
                                      for name in needed),
            "candidateVersionMarkerPresent": b"\x000.2.6\x00" in raw,
            "binarySourceProvenance": "NOT_EVALUATED"}
