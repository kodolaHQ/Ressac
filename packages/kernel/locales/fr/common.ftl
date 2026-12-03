# Partagé par plusieurs textes du noyau.

# Utilisé par les tests i18n : un pluriel.
kernel-test = { $n ->
    [one] { $n } élément
   *[other] { $n } éléments
}

## Words that change with the system: PLATFORM() is macos, linux or windows (src/i18n.ts).

# « PC » s'accorde comme « Mac » (ce, le, votre), ce qu'« ordinateur » ne fait pas.
-computer = { PLATFORM() ->
    [macos] Mac
   *[other] PC
}
