# Shared by several kernel texts.

# Used by the i18n tests: a plural.
kernel-test = { $n ->
    [one] { $n } item
   *[other] { $n } items
}

## Words that change with the system: PLATFORM() is macos, linux or windows (src/i18n.ts).

-computer = { PLATFORM() ->
    [macos] Mac
   *[other] computer
}
