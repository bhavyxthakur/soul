Put your own sound files here and list them in sounds.json, for example:

  ["swing_greatsword.mp3", "hit_greatsword.mp3", "roll.wav"]

Listed files are preloaded and play automatically; anything not listed stays silent.
Any format the browser can decode works (mp3, ogg, wav, m4a).

Sound names (file name without extension):
  swing_greatsword        greatsword light swing (blade becomes active)
  heavy_swing_greatsword  greatsword heavy swing
  hit_greatsword          greatsword light hit
  heavy_hit_greatsword    greatsword heavy hit
  swing_katana / heavy_swing_katana / hit_katana / heavy_hit_katana   katana equivalents
  swing_rapier / heavy_swing_rapier / hit_rapier / heavy_hit_rapier   rapier equivalents
  counter                 extra sting when a hit lands mid-attack (counter hit)
  roll                    dodge / backstep
  jump / land             jump takeoff / touching down (also a jump attack's slam)
  guard                   guard raised
  block                   a hit blocked by the guard
  deflect                 perfect deflect (the big "clang")
  guard_break             guard broken: the defender is stunned
  poise_break             stance broken by hits: the victim reels, open to a finisher
  finisher_greatsword     greatsword finisher starts (front-flip cleave)
  finisher_katana         katana finisher starts (sliding draw-cut)
  finisher_rapier         rapier finisher starts (pirouette thrust)
  finisher_hit            a finisher's blow lands
  death                   a fighter dies

Round / match calls:
  round_start             "Round N" appears
  final_round             the deciding round starts
  fight                   fighters are released
  round_won / round_lost  you won / lost a round
  victory / defeat / draw the match result
