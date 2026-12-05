/**
 * Deterministic 3D-lit ASCII sculpture for Bluff's landing hero: a tilted, side-notched
 * Bluff receipt ticket stamped by a sculpted beveled seal and piercing checkmark.
 *
 * Generated from signed-distance-field geometry (rounded notched ticket rim, embossed
 * ledger bars, beveled torus stamp ring, tapered checkmark capsule) with two-point studio
 * lighting, ambient occlusion, soft cast shadows, and 3x3 cell supersampling mapped onto
 * the 10-step ASCII density ramp (" .:-=+*#%@").
 *
 * Split into three aligned 50x28 monospace layers so the ticket paints statically while
 * the stamp ring and crimson checkmark settle once into exact cell registration.
 */

export const HERO_STAMP_RAMP = " .:-=+*#%@";
export const HERO_STAMP_COLS = 50;
export const HERO_STAMP_ROWS = 28;

export const HERO_TICKET_ROWS: readonly string[] = [
  "         .=++++++-::::::...                       ",
  "        .*=::----===++++++++*******-.             ",
  "        -+-.    ..................-*=.            ",
  "        ++:.                   .  -+=.            ",
  "       .*=. .+++===--::..        .=+-.            ",
  "       :*-.  .....::--====:      .==:             ",
  "       ++:. ..          .        :--.             ",
  "      .*=.  -=++++=.                              ",
  "      -*=.      ....                              ",
  "      =#+.                                        ",
  "      .:**:                                       ",
  "        -*-:                                      ",
  "        =+-:                                      ",
  "      .=+=-.                                      ",
  "    +*+==-.                                       ",
  "   :+=-..                                         ",
  "   ++=:                                           ",
  "  :*=-.                                           ",
  "  ++-.                                            ",
  " :*=:                                             ",
  " :**=-:..                                         ",
  "  :=+*###*+=-...                                  ",
  "     ..:-=+***+=-                                 ",
  "           ..:-====                               ",
  "                ...:                              ",
  "                                                  ",
  "                                                  ",
  "                                                  ",
];

export const HERO_RING_ROWS: readonly string[] = [
  "                                                  ",
  "                                                  ",
  "                                                  ",
  "                                                  ",
  "                                                  ",
  "                                                  ",
  "                                                  ",
  "                         .:=====-==-:.            ",
  "                      -+##*****##***++=-.         ",
  "                   .=%%#**####**********+=        ",
  "                  -#@%**#*+-:.....::::-=++        ",
  "                 =%@#**+-.           ...    =:    ",
  "                =%@#*+=.                   -*+-   ",
  "               -*@%*+-                     .=*+-  ",
  "               +#@*+-                     . :**+. ",
  "              :+%%*=:                     . :+#+- ",
  "              :+##+=.                      .:+#*= ",
  "              :+*#*=.                      .:*%*+ ",
  "              .=+#*=:                     ..-#%*+ ",
  "               =+**+-.                    .:+@#+- ",
  "               .=+**+-.                  .:=%@*+. ",
  "                :=+**+-.                .:=%@**-  ",
  "                 -=+**+=:.             .-*%%**=   ",
  "                   ==+**+=-:..     ...-+##***-    ",
  "                    -=++***+==-----=+****##+.     ",
  "                      :-=+*##********##%#+.       ",
  "                        ..-=+**######+=:          ",
  "                              .:::.               ",
];

export const HERO_CHECK_ROWS: readonly string[] = [
  "                                                  ",
  "                                                  ",
  "                                                  ",
  "                                                  ",
  "                                                  ",
  "                                                  ",
  "                                             .++. ",
  "                                            .#%*. ",
  "                                           .%%*:  ",
  "                                          :#%+.   ",
  "                                          #%+.    ",
  "                                        -%%+      ",
  "                                       =@%+       ",
  "                                     .+@%*:       ",
  "                                    .*@%*-        ",
  "                                   .#@%*-         ",
  "                        -%#=.     .#@%*-          ",
  "                        :+###+:  :#@%*-           ",
  "                         .:=*##+=#@%#=            ",
  "                           .:=*#%%#*=             ",
  "                              :=*##+              ",
  "                               .:--.              ",
  "                                                  ",
  "                                                  ",
  "                                                  ",
  "                                                  ",
  "                                                  ",
  "                                                  ",
];
