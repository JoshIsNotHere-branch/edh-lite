(() => {
  'use strict';

  const DB_NAME = 'edh_lite_offline_db';
  const DB_VERSION = 2;
  const STORE_NAME = 'kv';
  const SETS_CACHE_KEY = 'edh_lite_sets_v1';
  const LAST_CHECK_KEY = 'edh_lite_meta_checked_at';
  const IMG_PREFIX = 'https://cards.scryfall.io/';
  const PAGE_SIZE = 175;
  const SCRYFALL_HEADERS = { 'Accept': 'application/json;q=0.9,*/*;q=0.8' };
  let lastScryfallCallAt = 0;

  async function scryfallFetch(url, options = {}) {
    const waitMs = Math.max(0, 550 - (Date.now() - lastScryfallCallAt));
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    lastScryfallCallAt = Date.now();
    const res = await fetch(url, {
      ...options,
      headers: { ...SCRYFALL_HEADERS, ...(options.headers || {}) }
    });
    if (res.status === 429) {
      throw new Error('Scryfall rate limit reached (HTTP 429)');
    }
    return res;
  }

  const RARITY_MAP = { c: 'common', u: 'uncommon', r: 'rare', m: 'mythic', s: 'special', b: 'bonus' };

  const COMBO_STEPS_CACHE_KEY = 'edh_lite_combo_steps_v1';

  // Curated high-frequency Commander 2-card & 3-card combos available instantaneously even before combos-slim.json finishes syncing
  const BUILTIN_COMBOS = [
    { id: 'bi-dramatic-scepter', cards: ['Isochron Scepter', 'Dramatic Reversal'], results: ['Infinite untaps', 'Infinite mana', 'Infinite storm'], tc: 2, b4: 1, mana: '{2}', prereq: 'Isochron Scepter on the battlefield imprinting Dramatic Reversal; nonland permanents you control can tap to produce at least {2} ({3}+ for infinite mana).', steps: 'Tap nonland permanents for {3}+, pay {2} and tap Isochron Scepter to cast a copy of Dramatic Reversal, untapping Isochron Scepter and all nonland permanents you control. Repeat.' },
    { id: 'bi-reiterate-jeska', cards: ["Jeska's Will", 'Reiterate'], results: ['Infinite red mana', 'Infinite storm', 'Exile library to cast'], tc: 2, b4: 1, mana: '{2}{R} + {4}{R}{R}', prereq: 'An opponent has at least 7 cards in hand (or you control a Commander to also exile your library once infinite red mana is made).', steps: "Cast Jeska's Will choosing the first mode (or both if you control a commander); hold priority and cast Reiterate with buyback ({4}{R}{R}) copying Jeska's Will. Let the copy resolve for 7+ {R}, then cast Reiterate with buyback again for infinite {R} (and infinite impulse draw if you control a commander)." },
    { id: 'bi-reiterate-geyser', cards: ['Mana Geyser', 'Reiterate'], results: ['Infinite red mana', 'Infinite storm'], tc: 2, b4: 1, mana: '{3}{R}{R} + {4}{R}{R}', prereq: 'Opponents control at least 7 tapped lands total.', steps: 'Cast Mana Geyser; hold priority and copy it with Reiterate paying buyback ({4}{R}{R}). Resolve the copy for 7+ {R} and repeat.' },
    { id: 'bi-reiterate-turnabout', cards: ['Turnabout', 'Reiterate'], results: ['Infinite mana', 'Infinite storm'], tc: 2, b4: 1, mana: '{2}{U}{U} + {4}{R}{R}', prereq: 'Lands (or artifacts) you control can tap for at least 7 mana including {R}{R}.', steps: 'Cast Turnabout targeting yourself; hold priority and copy it with Reiterate with buyback, floating mana between copies.' },
    { id: 'bi-reiterate-bounty', cards: ["Brass's Bounty", 'Reiterate'], results: ['Infinite Treasure tokens', 'Infinite mana', 'Infinite storm'], tc: 2, b4: 1, mana: '{6}{R} + {4}{R}{R}', prereq: 'You control at least 7 lands.', steps: "Cast Brass's Bounty; hold priority and copy it with Reiterate with buyback ({4}{R}{R}), creating 7+ Treasures on each resolution." },
    { id: 'bi-oracle-consult', cards: ["Thassa's Oracle", 'Demonic Consultation'], results: ['Win the game'], tc: 2, b4: 1, mana: '{U}{U}{B}', steps: "Cast Thassa's Oracle; holding priority on its ETB trigger, cast Demonic Consultation naming a card not in your library to exile your library and win when the trigger resolves." },
    { id: 'bi-oracle-pact', cards: ["Thassa's Oracle", 'Tainted Pact'], results: ['Win the game'], tc: 2, b4: 1, mana: '{1}{U}{U}{B}', prereq: 'Singleton mana base (no duplicate card names in library).', steps: "Cast Thassa's Oracle; in response to its ETB trigger, exile your library with Tainted Pact and win on resolution." },
    { id: 'bi-prossh-fc', cards: ['Prossh, Skyraider of Kher', 'Food Chain'], results: ['Infinite creature mana', 'Infinite Kobold tokens', 'Infinite ETB/LTB'], tc: 2, b4: 1, mana: '{2}{G}', prereq: 'Food Chain on the battlefield or mana to cast both.', steps: "Exile Prossh and Kobold tokens to Food Chain for mana exceeding Prossh's cost plus commander tax, recasting Prossh from the command zone for infinite tokens and creature-only mana." },
    { id: 'bi-squee-fc', cards: ['Squee, the Immortal', 'Food Chain'], results: ['Infinite creature mana', 'Infinite storm'], tc: 2, b4: 1, mana: '{2}{G}', steps: 'Exile Squee to Food Chain for 4 creature mana and recast Squee from exile for {1}{R}{R}, netting 1 mana each loop.' },
    { id: 'bi-scourge-fc', cards: ['Eternal Scourge', 'Food Chain'], results: ['Infinite creature mana'], tc: 2, b4: 1, mana: '{2}{G}', steps: 'Exile Eternal Scourge to Food Chain for 4 creature mana and recast it from exile for {3}, netting 1 creature mana per loop.' },
    { id: 'bi-misthollow-fc', cards: ['Misthollow Griffin', 'Food Chain'], results: ['Infinite creature mana'], tc: 2, b4: 1, mana: '{2}{G}', steps: 'Exile Misthollow Griffin to Food Chain for 5 creature mana and recast it from exile for {2}{U}{U}, netting 1 creature mana per loop.' },
    { id: '3519-8294', cards: ['Khan, Vengeful Heart', 'Food Chain'], results: ['Infinite creature mana', 'Infinite ETB/LTB', 'Near-infinite card draw (with Commander)'], tc: 2, b4: 1, mana: '{2}{G}', prereq: 'Food Chain on the battlefield and mana/creatures to cast or exile Khan.', steps: 'Exile Khan, Vengeful Heart to Food Chain for 5 mana of any one color for creatures, then recast Khan from exile for {3}{B} netting +1 creature mana per loop for infinite creature mana of all colors. With infinite mana, cast your Commander and cast Khan sacrificing your Commander to draw two cards, repeating to draw your deck.' },
    { id: 'bi-chatterfang-plunderer', cards: ['Chatterfang, Squirrel General', 'Pitiless Plunderer'], results: ['Infinite death triggers', 'Infinite Treasure/mana (with 2+ Squirrels)'], tc: 2, b4: 1, mana: '{B}', prereq: 'Both on battlefield plus at least two Squirrel tokens.', steps: 'Activate Chatterfang sacrificing Squirrels; Pitiless Plunderer creates Treasures and Chatterfang creates replacement Squirrels to loop creature removal and death triggers.' },
    { id: 'bi-chatterfang-soultrader', cards: ['Chatterfang, Squirrel General', 'Warren Soultrader'], results: ['Infinite death triggers', 'Near-infinite Treasure & Squirrel tokens'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both on the battlefield plus at least one other creature and life to pay.', steps: 'Sacrifice a creature to Warren Soultrader paying 1 life to create a Treasure; Chatterfang creates a Squirrel token, which you can sacrifice to repeat.' },
    { id: 'bi-godo-helm', cards: ['Godo, Bandit Warlord', 'Helm of the Host'], results: ['Infinite combat phases', 'Infinite hasty tokens'], tc: 2, b4: 1, mana: '{5}', prereq: 'Godo on the battlefield (Godo tutors Helm on ETB).', steps: 'Equip Helm of the Host to Godo; each combat creates a nonlegendary hasty Godo copy that untaps and triggers an additional combat phase.' },
    { id: 'bi-aurelia-helm', cards: ['Aurelia, the Warleader', 'Helm of the Host'], results: ['Infinite combat phases', 'Infinite hasty tokens'], tc: 2, b4: 1, mana: '{5}', prereq: 'Aurelia and Helm of the Host on the battlefield.', steps: 'Equip Helm of the Host to Aurelia; at the beginning of combat, create a nonlegendary Aurelia token that attacks for the first time to untap your creatures and grant an extra combat step indefinitely.' },
    { id: 'bi-aggravated-reaver', cards: ['Aggravated Assault', 'The Reaver Cleaver'], results: ['Infinite combat phases', 'Infinite Treasure tokens'], tc: 2, b4: 1, mana: '{3}{R}{R}', prereq: 'Equipped creature can deal 5+ combat damage to a player.', steps: 'Deal 5+ combat damage with the Reaver Cleaver creature to create 5+ Treasures, then sacrifice 5 Treasures to activate Aggravated Assault for infinite combat phases.' },
    { id: 'bi-aggravated-feast', cards: ['Aggravated Assault', 'Sword of Feast and Famine'], results: ['Infinite combat phases', 'Infinite untaps'], tc: 2, b4: 1, mana: '{3}{R}{R}', prereq: 'Equipped creature can deal combat damage to a player; lands tap for {3}{R}{R}+.', steps: 'Connect with Sword of Feast and Famine to untap all your lands, then pay {3}{R}{R} to Aggravated Assault for another combat phase.' },
    { id: 'bi-aggravated-neheb', cards: ['Aggravated Assault', 'Neheb, the Eternal'], results: ['Infinite combat phases', 'Infinite red mana'], tc: 2, b4: 1, mana: '{3}{R}{R}', prereq: 'Opponents lose at least 5 life during combat.', steps: 'Move to postcombat main phase to add 5+ {R} from Neheb, then spend {3}{R}{R} on Aggravated Assault for infinite combats and mana.' },
    { id: 'bi-aggravated-ventmaw', cards: ['Aggravated Assault', 'Savage Ventmaw'], results: ['Infinite combat phases', 'Infinite mana'], tc: 2, b4: 1, mana: '{0}', prereq: 'Savage Ventmaw able to attack cleanly.', steps: 'Attack with Savage Ventmaw to add {R}{R}{R}{G}{G}{G}, spending {3}{R}{R} in main phase 2 to activate Aggravated Assault.' },
    { id: 'bi-kiki-zealous', cards: ['Kiki-Jiki, Mirror Breaker', 'Zealous Conscripts'], results: ['Infinite hasty tokens', 'Infinite combat damage'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both on the battlefield; Kiki-Jiki untapped.', steps: "Tap Kiki-Jiki to copy Zealous Conscripts; the copy's ETB untaps Kiki-Jiki. Repeat for infinite hasty 3/3 attackers." },
    { id: 'bi-kiki-combat', cards: ['Kiki-Jiki, Mirror Breaker', 'Combat Celebrant'], results: ['Infinite combat phases', 'Infinite tokens'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both on the battlefield.', steps: 'Copy Combat Celebrant with Kiki-Jiki and exert the token as it attacks to untap Kiki-Jiki and get an additional combat phase.' },
    { id: 'bi-kiki-felidar', cards: ['Kiki-Jiki, Mirror Breaker', 'Felidar Guardian'], results: ['Infinite hasty tokens'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both on the battlefield.', steps: 'Copy Felidar Guardian with Kiki-Jiki; flicker Kiki-Jiki with the copy so Kiki-Jiki returns untapped with haste.' },
    { id: 'bi-kiki-resto', cards: ['Kiki-Jiki, Mirror Breaker', 'Restoration Angel'], results: ['Infinite hasty tokens'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both on the battlefield.', steps: 'Copy Restoration Angel with Kiki-Jiki; flicker Kiki-Jiki with the token so it returns untapped with haste.' },
    { id: 'bi-twin-pestermite', cards: ['Splinter Twin', 'Pestermite'], results: ['Infinite hasty tokens'], tc: 2, b4: 1, mana: '{2}{R}{R}', prereq: 'Pestermite on the battlefield without summoning sickness.', steps: 'Enchant Pestermite with Splinter Twin; tap Pestermite to create a hasty copy whose ETB untaps the enchanted Pestermite.' },
    { id: 'bi-twin-exarch', cards: ['Splinter Twin', 'Deceiver Exarch'], results: ['Infinite hasty tokens'], tc: 2, b4: 1, mana: '{2}{R}{R}', prereq: 'Deceiver Exarch on the battlefield without summoning sickness.', steps: 'Enchant Deceiver Exarch with Splinter Twin; tap Exarch to create a hasty copy that untaps the enchanted Exarch.' },
    { id: 'bi-heliod-ballista', cards: ['Heliod, Sun-Crowned', 'Walking Ballista'], results: ['Infinite damage', 'Infinite lifegain'], tc: 2, b4: 1, mana: '{1}{W}', prereq: 'Heliod on battlefield; Walking Ballista on battlefield with at least two +1/+1 counters.', steps: 'Give Walking Ballista lifelink with Heliod; remove a +1/+1 counter to deal 1 damage, gaining 1 life and triggering Heliod to put a +1/+1 counter back on Ballista.' },
    { id: 'bi-sanguine-exquisite', cards: ['Sanguine Bond', 'Exquisite Blood'], results: ['Infinite lifeloss', 'Infinite lifegain', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both enchantments on the battlefield; you gain life or an opponent loses life.', steps: 'Any life you gain triggers Sanguine Bond to make an opponent lose life, which triggers Exquisite Blood to gain you life until all opponents are at 0.' },
    { id: 'bi-vito-exquisite', cards: ['Vito, Thorn of the Dusk Rose', 'Exquisite Blood'], results: ['Infinite lifeloss', 'Infinite lifegain', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both on the battlefield; you gain life or an opponent loses life.', steps: 'Vito and Exquisite Blood trigger each other in a closed loop until every opponent loses all their life.' },
    { id: 'bi-conqueror-sanguine', cards: ['Bloodthirsty Conqueror', 'Sanguine Bond'], results: ['Infinite lifeloss', 'Infinite lifegain', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both on the battlefield; you gain life or an opponent loses life.', steps: 'Sanguine Bond and Bloodthirsty Conqueror trigger each other repeatedly to drain the table.' },
    { id: 'bi-conqueror-vito', cards: ['Bloodthirsty Conqueror', 'Vito, Thorn of the Dusk Rose'], results: ['Infinite lifeloss', 'Infinite lifegain', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both on the battlefield; you gain life or an opponent loses life.', steps: 'Vito and Bloodthirsty Conqueror trigger each other in a mandatory drain loop.' },
    { id: 'bi-dina-exquisite', cards: ['Dina, Soul Steeper', 'Exquisite Blood'], results: ['Infinite lifeloss', 'Infinite lifegain', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both on the battlefield; you gain life or an opponent loses life.', steps: 'Dina triggers whenever you gain life to make each opponent lose 1 life, triggering Exquisite Blood until the table is drained.' },
    { id: 'bi-tenacity-exquisite', cards: ['Enduring Tenacity', 'Exquisite Blood'], results: ['Infinite lifeloss', 'Infinite lifegain', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both on the battlefield; you gain life or an opponent loses life.', steps: 'Enduring Tenacity and Exquisite Blood loop life gain and life loss until opponents hit 0.' },
    { id: 'bi-aetherflux-exquisite', cards: ['Aetherflux Reservoir', 'Exquisite Blood'], results: ['Near-infinite lifeloss', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both on the battlefield and >50 life.', steps: 'Pay 50 life to deal 50 damage to an opponent with Aetherflux Reservoir; Exquisite Blood gains 50 life back so you can repeat for each opponent.' },
    { id: 'bi-niv-curiosity', cards: ['Niv-Mizzet, Parun', 'Curiosity'], results: ['Near-infinite damage', 'Near-infinite card draw'], tc: 2, b4: 1, mana: '{U}', prereq: 'Niv-Mizzet on the battlefield.', steps: 'Enchant Niv-Mizzet with Curiosity and draw a card; Niv-Mizzet deals 1 damage to an opponent, triggering Curiosity to draw another card.' },
    { id: 'bi-niv-ophidian', cards: ['Niv-Mizzet, Parun', 'Ophidian Eye'], results: ['Near-infinite damage', 'Near-infinite card draw'], tc: 2, b4: 1, mana: '{2}{U}', prereq: 'Niv-Mizzet on the battlefield.', steps: 'Flash in Ophidian Eye on Niv-Mizzet; each card drawn triggers 1 damage to an opponent, drawing another card.' },
    { id: 'bi-stella-cerulean', cards: ['Stella Lee, Wild Card', 'Cerulean Wisps'], results: ['Infinite card draw', 'Infinite magecraft'], tc: 2, b4: 1, mana: '{U}', prereq: 'Stella Lee untapped; Cerulean Wisps is your 3rd+ spell this turn.', steps: 'Cast Cerulean Wisps targeting Stella Lee and tap Stella Lee to copy it; each copy untaps Stella Lee and draws a card.' },
    { id: 'bi-stella-twisted', cards: ['Stella Lee, Wild Card', 'Twisted Fealty'], results: ['Infinite Wicked Role drain', 'Win the game'], tc: 2, b4: 1, mana: '{2}{R}', prereq: 'Stella Lee untapped; Twisted Fealty is your 3rd+ spell this turn.', steps: 'Copy Twisted Fealty targeting Stella Lee repeatedly; each new Wicked Role replaces the previous one, draining each opponent for 1 life infinitely.' },
    { id: 'bi-witherbloom-chain', cards: ['Witherbloom Apprentice', 'Chain of Smog'], results: ['Infinite lifeloss', 'Infinite lifegain', 'Win the game'], tc: 2, b4: 1, mana: '{1}{B}', prereq: 'Witherbloom Apprentice on the battlefield.', steps: 'Cast Chain of Smog targeting yourself and copy it repeatedly targeting yourself (even with 0 cards in hand); each copy triggers Witherbloom Apprentice to drain opponents.' },
    { id: 'bi-onyx-chain', cards: ['Professor Onyx', 'Chain of Smog'], results: ['Infinite lifeloss', 'Infinite lifegain', 'Win the game'], tc: 2, b4: 1, mana: '{1}{B}', prereq: 'Professor Onyx on the battlefield.', steps: 'Target yourself repeatedly with Chain of Smog copies to trigger Professor Onyx magecraft drain infinitely.' },
    { id: 'bi-malcolm-glint', cards: ['Malcolm, Keen-Eyed Navigator', 'Glint-Horn Buccaneer'], results: ['Near-infinite damage', 'Near-infinite Treasure'], tc: 2, b4: 1, mana: '{1}{R}', prereq: 'Both on the battlefield; Glint-Horn Buccaneer attacking with 2+ opponents.', steps: 'Activate Glint-Horn Buccaneer while attacking to ping each opponent; Malcolm creates up to 3 Treasures to re-activate Glint-Horn.' },
    { id: 'bi-basalt-rings', cards: ['Basalt Monolith', 'Rings of Brighthearth'], results: ['Infinite colorless mana'], tc: 2, b4: 1, mana: '{2}', prereq: 'Both on battlefield plus {2} available.', steps: 'Tap Basalt Monolith for {C}{C}{C}, pay {3} to untap it, and pay {2} to Rings of Brighthearth to copy the untap ability, tapping Monolith in response for net +{C} per loop.' },
    { id: 'bi-basalt-forsaken', cards: ['Basalt Monolith', 'Forsaken Monument'], results: ['Infinite colorless mana'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both on the battlefield.', steps: 'Tap Basalt Monolith for {C}{C}{C}{C} thanks to Forsaken Monument and pay {3} to untap it, netting {C} each loop.' },
    { id: 'bi-grim-power', cards: ['Grim Monolith', 'Power Artifact'], results: ['Infinite colorless mana'], tc: 2, b4: 1, mana: '{U}{U}', prereq: 'Grim Monolith on the battlefield.', steps: 'Enchant Grim Monolith with Power Artifact so its untap ability costs {2}, tapping for {C}{C}{C} and untapping for {2}.' },
    { id: 'bi-basalt-power', cards: ['Basalt Monolith', 'Power Artifact'], results: ['Infinite colorless mana'], tc: 2, b4: 1, mana: '{U}{U}', prereq: 'Basalt Monolith on the battlefield.', steps: 'Enchant Basalt Monolith with Power Artifact so its untap ability costs {1}, tapping for {C}{C}{C} and untapping for {1}.' },
    { id: 'bi-dualcaster-twinflame', cards: ['Dualcaster Mage', 'Twinflame'], results: ['Infinite hasty tokens', 'Win the game'], tc: 2, b4: 1, mana: '{1}{R}{R}{R}{R}', prereq: 'At least one creature you control on the battlefield.', steps: 'Cast Twinflame targeting your creature; hold priority and flash in Dualcaster Mage copying Twinflame targeting Dualcaster Mage for infinite hasty 2/2 mages.' },
    { id: 'bi-dualcaster-molten', cards: ['Dualcaster Mage', 'Molten Duplication'], results: ['Infinite hasty tokens', 'Win the game'], tc: 2, b4: 1, mana: '{1}{R}{R}{R}{R}', prereq: 'At least one artifact or creature you control.', steps: 'Cast Molten Duplication and flash in Dualcaster Mage copying it repeatedly for infinite hasty tokens.' },
    { id: 'bi-time-sieve-thopter', cards: ['Time Sieve', 'Thopter Assembly'], results: ['Infinite extra turns'], tc: 2, b4: 1, mana: '{6}', prereq: 'Time Sieve on battlefield; no other Thopters controlled.', steps: 'At upkeep, Thopter Assembly returns to hand and creates five Thopters; sacrifice the five Thopters to Time Sieve for an extra turn and replay Thopter Assembly.' },
    { id: 'bi-painter-grindstone', cards: ["Painter's Servant", 'Grindstone'], results: ['Infinite mill', 'Eliminate target player'], tc: 2, b4: 1, mana: '{3}', prereq: 'Both on the battlefield.', steps: "Painter's Servant makes all cards in libraries share a color so one Grindstone activation mills a player's entire library." },
    { id: 'bi-mindcrank-duskmantle', cards: ['Mindcrank', 'Duskmantle Guildmage'], results: ['Infinite mill', 'Infinite lifeloss', 'Win the game'], tc: 2, b4: 1, mana: '{1}{U}{B}', prereq: 'Both on the battlefield; opponent mills a card or loses life.', steps: "Activate Duskmantle Guildmage's first ability; any card milled or life lost triggers Mindcrank and Guildmage in a lethal loop." },
    { id: 'bi-mindcrank-bloodchief', cards: ['Mindcrank', 'Bloodchief Ascension'], results: ['Infinite mill', 'Infinite lifeloss', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Bloodchief Ascension active with 3+ quest counters.', steps: 'Any card hitting an opponent graveyard or life lost triggers Mindcrank and Bloodchief Ascension infinitely.' },
    { id: 'bi-drannith-pool', cards: ['Drannith Magistrate', 'Knowledge Pool'], results: ['Hard lock (opponents cannot cast spells)'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both on the battlefield.', steps: 'Knowledge Pool exiles spells cast from hand and forces players to cast from exile, which Drannith Magistrate forbids for opponents.' },
    { id: 'bi-teferi-pool', cards: ['Teferi, Time Raveler', 'Knowledge Pool'], results: ['Hard lock (opponents cannot cast spells)'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both on the battlefield.', steps: 'Knowledge Pool requires casting the replacement spell while its trigger is on the stack, which Teferi forbids for opponents.' },
    { id: 'bi-breach-led-freeze', cards: ['Underworld Breach', "Lion's Eye Diamond", 'Brain Freeze'], results: ['Infinite mill', 'Infinite storm', 'Win the game'], tc: 3, b4: 0, mana: '{1}{R}', prereq: 'At least 3–6 other cards in hand/graveyard.', steps: "Escape Lion's Eye Diamond for {U}{U}{U} and escape Brain Freeze targeting yourself to fuel Underworld Breach, building storm to mill out all opponents." },
    // --- Additional Top Most-Played Commander Combos (140 Total Instant Core) ---
    { id: 'bi-hullbreaker-sol-petal', cards: ['Hullbreaker Horror', 'Sol Ring', 'Lotus Petal'], results: ['Infinite colorless mana', 'Infinite storm'], tc: 3, b4: 0, mana: '{0}', prereq: 'Hullbreaker Horror and Sol Ring on the battlefield; Lotus Petal in hand.', steps: 'Tap Sol Ring for {C}{C}. Cast Lotus Petal triggering Hullbreaker Horror to return Sol Ring to hand. Crack Lotus Petal or alternate casting two cheap rocks to net infinite colorless mana and storm.' },
    { id: 'bi-hullbreaker-sol-mox-opal', cards: ['Hullbreaker Horror', 'Sol Ring', 'Mox Opal'], results: ['Infinite colored mana', 'Infinite colorless mana', 'Infinite storm'], tc: 3, b4: 0, mana: '{0}', prereq: 'Metalcraft active alongside Hullbreaker Horror.', steps: 'Float mana from Sol Ring and Mox Opal, casting each to bounce the other via Hullbreaker Horror triggers for infinite mana and storm.' },
    { id: 'bi-hullbreaker-sol-mox-amber', cards: ['Hullbreaker Horror', 'Sol Ring', 'Mox Amber'], results: ['Infinite colored mana', 'Infinite colorless mana', 'Infinite storm'], tc: 3, b4: 0, mana: '{0}', prereq: 'You control a legendary creature or planeswalker alongside Hullbreaker Horror.', steps: 'Tap Sol Ring for {C}{C} and Mox Amber for colored mana, casting each to bounce the other with Hullbreaker Horror for infinite mana.' },
    { id: 'bi-hullbreaker-sol-chalice', cards: ['Hullbreaker Horror', 'Sol Ring', 'Everflowing Chalice'], results: ['Infinite colorless mana', 'Infinite storm'], tc: 3, b4: 0, mana: '{0}', prereq: 'Hullbreaker Horror and Sol Ring on the battlefield; Everflowing Chalice in hand.', steps: 'Tap Sol Ring for {C}{C}. Cast Everflowing Chalice for {0} bouncing Sol Ring; cast Sol Ring for {1} bouncing Everflowing Chalice, netting {C} each cycle.' },
    { id: 'bi-breach-petal-freeze', cards: ['Underworld Breach', 'Lotus Petal', 'Brain Freeze'], results: ['Infinite self-mill', 'Infinite mill', 'Infinite storm'], tc: 3, b4: 0, mana: '{1}{U}', prereq: 'Underworld Breach on the battlefield; sufficient cards in graveyard/storm to start escaping.', steps: 'Escape Lotus Petal and Brain Freeze targeting yourself to mill 9+ cards per cycle, netting graveyard fuel and storm before milling out all opponents.' },
    { id: 'bi-breach-led-wheel', cards: ['Underworld Breach', "Lion's Eye Diamond", 'Wheel of Fortune'], results: ['Infinite draw', 'Infinite loot', 'Infinite mana'], tc: 3, b4: 0, mana: '{0}', prereq: 'Underworld Breach on the battlefield; at least 6 other cards in hand/graveyard.', steps: "Crack Lion's Eye Diamond for {R}{R}{R}, escape Wheel of Fortune discarding 7 fresh cards to fuel escaping LED and Wheel repeatedly." },
    { id: 'bi-gravecrawler-paltar', cards: ['Gravecrawler', 'Phyrexian Altar'], results: ['Infinite death triggers', 'Infinite ETB', 'Infinite storm'], tc: 2, b4: 0, req: 'Another Zombie', mana: '{0}', prereq: 'You control another Zombie alongside Phyrexian Altar.', steps: 'Sacrifice Gravecrawler to Phyrexian Altar for {B}, then cast Gravecrawler from your graveyard using that {B}. Repeat.' },
    { id: 'bi-gravecrawler-soultrader', cards: ['Gravecrawler', 'Warren Soultrader'], results: ['Infinite death triggers', 'Infinite ETB', 'Near-infinite storm'], tc: 2, b4: 1, mana: '{0}', prereq: 'Warren Soultrader (a Zombie) on the battlefield; life > 1 (or lifegain payoff for true infinite).', steps: 'Pay 1 life and sacrifice Gravecrawler to Warren Soultrader to create a Treasure, then sacrifice the Treasure for {B} to recast Gravecrawler from your graveyard.' },
    { id: 'bi-gravecrawler-plunderer-feeder', cards: ['Gravecrawler', 'Pitiless Plunderer', 'Carrion Feeder'], results: ['Infinite death triggers', 'Infinite +1/+1 counters', 'Infinite storm'], tc: 3, b4: 0, mana: '{0}', prereq: 'Pitiless Plunderer and Carrion Feeder (a Zombie) on the battlefield.', steps: 'Sacrifice Gravecrawler to Carrion Feeder; Pitiless Plunderer creates a Treasure. Sacrifice the Treasure for {B} to recast Gravecrawler from your graveyard.' },
    { id: 'bi-plunderer-skeleton-ashnod', cards: ['Pitiless Plunderer', 'Reassembling Skeleton', "Ashnod's Altar"], results: ['Infinite colorless mana', 'Infinite death triggers', 'Infinite ETB'], tc: 3, b4: 0, mana: '{0}', prereq: "Pitiless Plunderer and Ashnod's Altar on the battlefield; Reassembling Skeleton in play or graveyard.", steps: "Sacrifice Reassembling Skeleton to Ashnod's Altar for {C}{C}, triggering Pitiless Plunderer to create a Treasure. Use {1}{B} ({C} + Treasure) to return Reassembling Skeleton to play, netting {C} each loop." },
    { id: 'bi-citadel-top-reservoir', cards: ["Bolas's Citadel", "Sensei's Divining Top", 'Aetherflux Reservoir'], results: ['Infinite lifegain', 'Infinite damage', 'Draw your library'], tc: 3, b4: 0, mana: '{0}', prereq: 'All three permanents on the battlefield; life > 1.', steps: "Tap Sensei's Divining Top to draw a card and put Top on top of your library. Pay 1 life via Bolas's Citadel to cast Top from the top of your library, triggering Aetherflux Reservoir to gain escalating life and deal 50 damage to each opponent." },
    { id: 'bi-forge-top-foundry', cards: ['Mystic Forge', "Sensei's Divining Top", 'Foundry Inspector'], results: ['Draw your library', 'Infinite storm', 'Infinite artifact ETB'], tc: 3, b4: 0, mana: '{0}', prereq: 'All three permanents on the battlefield.', steps: "Tap Sensei's Divining Top to draw a card and place Top on top of your library, then cast Top from the top of your library for {0} via Mystic Forge + Foundry Inspector." },
    { id: 'bi-glaring-top-forge', cards: ['Glaring Fleshraker', "Sensei's Divining Top", 'Mystic Forge'], results: ['Infinite damage', 'Draw your library', 'Infinite colorless mana'], tc: 3, b4: 0, mana: '{0}', prereq: 'All three permanents on the battlefield.', steps: "Tap Sensei's Divining Top to draw a card and put it on top of your library. Cast Top via Mystic Forge triggering Glaring Fleshraker to create an Eldrazi Spawn (which sacs for {C} to pay for Top) and deal 1 damage to each opponent." },
    { id: 'bi-heliod-triskelion', cards: ['Heliod, Sun-Crowned', 'Triskelion'], results: ['Infinite damage', 'Infinite lifegain'], tc: 2, b4: 1, mana: '{1}{W}', prereq: 'Heliod on the battlefield; Triskelion on the battlefield with at least two +1/+1 counters.', steps: 'Give Triskelion lifelink with Heliod for {1}{W}. Remove a +1/+1 counter from Triskelion to deal 1 damage to an opponent; lifelink gains 1 life and Heliod puts a +1/+1 counter back onto Triskelion.' },
    { id: 'bi-mikaeus-ballista', cards: ['Mikaeus, the Unhallowed', 'Walking Ballista'], results: ['Infinite damage', 'Infinite death triggers'], tc: 2, b4: 0, req: 'Free sacrifice outlet', mana: '{0}', prereq: 'Mikaeus on the battlefield alongside a free sacrifice outlet; Walking Ballista enters.', steps: 'Walking Ballista gets +1/+1 from Mikaeus. Remove counters to ping an opponent and sacrifice it; undying returns it with a +1/+1 counter to repeat.' },
    { id: 'bi-mikaeus-triskelion', cards: ['Mikaeus, the Unhallowed', 'Triskelion'], results: ['Infinite damage', 'Infinite death triggers', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both creatures on the battlefield.', steps: 'Triskelion enters with three +1/+1 counters and has +1/+1 from Mikaeus. Remove one counter to ping an opponent and two counters to deal 2 damage to Triskelion itself, killing it; undying returns it with four +1/+1 counters. Repeat.' },
    { id: 'bi-peregrine-deadeye', cards: ['Peregrine Drake', 'Deadeye Navigator'], results: ['Infinite colored mana', 'Infinite ETB', 'Infinite blink'], tc: 2, b4: 1, mana: '{1}{U}', prereq: 'Soulbond paired on the battlefield; lands you control produce at least {2}{U}.', steps: 'Pay {1}{U} to blink Peregrine Drake with Deadeye Navigator, untapping up to five lands on ETB and re-pairing soulbond to float infinite mana.' },
    { id: 'bi-peregrine-emiel', cards: ['Peregrine Drake', 'Emiel the Blessed'], results: ['Infinite colored mana', 'Infinite ETB', 'Infinite blink'], tc: 2, b4: 1, mana: '{3}', prereq: 'Both on the battlefield; five lands you control tap for at least {4}.', steps: 'Tap five lands for 4+ mana, pay {3} to blink Peregrine Drake with Emiel the Blessed, untapping those five lands to net infinite mana.' },
    { id: 'bi-ghostly-drake-archaeomancer', cards: ['Ghostly Flicker', 'Peregrine Drake', 'Archaeomancer'], results: ['Infinite colored mana', 'Infinite ETB', 'Infinite storm'], tc: 3, b4: 0, mana: '{2}{U}', prereq: 'Peregrine Drake and Archaeomancer on the battlefield; five lands produce at least {3}{U}.', steps: 'Cast Ghostly Flicker targeting Peregrine Drake and Archaeomancer, untapping five lands and returning Ghostly Flicker to your hand to repeat.' },
    { id: 'bi-ghostly-naru', cards: ['Ghostly Flicker', 'Naru Meha, Master Wizard'], results: ['Infinite colored mana', 'Infinite ETB', 'Infinite blink'], tc: 2, b4: 1, mana: '{2}{U} + {2}{U}{U}', prereq: 'You control a land.', steps: 'Cast Ghostly Flicker targeting two lands; hold priority and cast Naru Meha copying Ghostly Flicker targeting Naru Meha and a land, untapping the land for infinite mana and ETBs.' },
    { id: 'bi-displacer-teferi-sol', cards: ['Displacer Kitten', 'Teferi, Time Raveler', 'Sol Ring'], results: ['Draw your library', 'Infinite colorless mana', 'Infinite storm'], tc: 3, b4: 0, mana: '{0}', prereq: 'Displacer Kitten, Teferi, Time Raveler, and Sol Ring (or a 0-mana rock) on the battlefield.', steps: 'Tap Sol Ring for {C}{C}, activate Teferi (-3) bouncing Sol Ring and drawing a card, then cast Sol Ring for {1} triggering Displacer Kitten to blink Teferi back to 4 loyalty. Net {C} and draw 1 card per loop.' },
    { id: 'bi-niv-keen-sense', cards: ['Niv-Mizzet, Parun', 'Keen Sense'], results: ['Infinite damage', 'Draw your library'], tc: 2, b4: 1, mana: '{G}', prereq: 'Niv-Mizzet, Parun enchanted with Keen Sense; opponents total life <= cards in your library.', steps: 'Draw a card or cast an instant/sorcery so Niv-Mizzet deals 1 damage to an opponent; Keen Sense draws a card, triggering Niv-Mizzet again.' },
    { id: 'bi-niv-tandem', cards: ['Niv-Mizzet, Parun', 'Tandem Lookout'], results: ['Infinite damage', 'Draw your library'], tc: 2, b4: 1, mana: '{0}', prereq: 'Niv-Mizzet, Parun soulbonded with Tandem Lookout.', steps: 'Trigger a card draw so Niv-Mizzet deals 1 damage to an opponent, causing Tandem Lookout to draw a card and repeat.' },
    { id: 'bi-niv-firemind-curiosity', cards: ['Niv-Mizzet, the Firemind', 'Curiosity'], results: ['Infinite damage', 'Draw your library'], tc: 2, b4: 1, mana: '{U}', prereq: 'Niv-Mizzet, the Firemind enchanted with Curiosity and untapped.', steps: 'Tap Niv-Mizzet to draw a card, dealing 1 damage to an opponent and triggering Curiosity to draw again.' },
    { id: 'bi-niv-visionary-parun', cards: ['Niv-Mizzet, Visionary', 'Niv-Mizzet, Parun'], results: ['Infinite damage', 'Draw your library'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both Niv-Mizzets on the battlefield.', steps: 'Deal 1 noncombat damage to an opponent with Niv-Mizzet, Parun; Niv-Mizzet, Visionary draws a card, triggering Parun again.' },
    { id: 'bi-malcolm-reckless', cards: ['Malcolm, Keen-Eyed Navigator', 'Reckless Fireweaver'], results: ['Infinite damage', 'Infinite Treasure tokens'], tc: 2, b4: 0, req: 'Type-change effect making Fireweaver a Pirate', mana: '{0}', prereq: 'Reckless Fireweaver turned into a Pirate alongside Malcolm.', steps: 'An artifact enters, Reckless Fireweaver deals 1 damage to each opponent, and since it is a Pirate, Malcolm creates up to 3 Treasures, re-triggering Fireweaver infinitely.' },
    { id: 'bi-kinnan-basalt', cards: ['Kinnan, Bonder Prodigy', 'Basalt Monolith'], results: ['Infinite colorless mana'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both permanents on the battlefield; Basalt Monolith untapped.', steps: 'Tap Basalt Monolith for {C}{C}{C}{C} (boosted by Kinnan), then pay {3} to untap Basalt Monolith, netting {C} each cycle.' },
    { id: 'bi-zirda-basalt', cards: ['Zirda, the Dawnwaker', 'Basalt Monolith'], results: ['Infinite colorless mana'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both permanents on the battlefield.', steps: 'Tap Basalt Monolith for {C}{C}{C} and pay {1} (reduced by Zirda) to untap it, netting {C}{C} per loop.' },
    { id: 'bi-zirda-grim', cards: ['Zirda, the Dawnwaker', 'Grim Monolith'], results: ['Infinite colorless mana'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both permanents on the battlefield.', steps: 'Tap Grim Monolith for {C}{C}{C} and pay {2} (reduced from {4} by Zirda) to untap it, netting {C} per loop.' },
    { id: 'bi-devoted-swift', cards: ['Devoted Druid', 'Swift Reconfiguration'], results: ['Infinite green mana'], tc: 2, b4: 1, mana: '{W}', prereq: 'Devoted Druid on the battlefield; cast Swift Reconfiguration on it.', steps: 'Swift Reconfiguration turns Devoted Druid into a noncreature Vehicle artifact (no summoning sickness and ignores toughness death), allowing you to tap for {G} and put -1/-1 counters on it infinitely.' },
    { id: 'bi-devoted-vizier', cards: ['Devoted Druid', 'Vizier of Remedies'], results: ['Infinite green mana'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both creatures on the battlefield; Devoted Druid not summoning sick.', steps: 'Tap Devoted Druid for {G}, then activate its untap ability; Vizier of Remedies reduces the -1/-1 counter placed to zero. Repeat.' },
    { id: 'bi-devoted-machine-god', cards: ['Devoted Druid', "Machine God's Effigy"], results: ['Infinite green mana', 'Infinite blue mana'], tc: 2, b4: 1, mana: '{2}{U}{U}', prereq: "Devoted Druid on the battlefield as Machine God's Effigy enters.", steps: "Have Machine God's Effigy enter as a noncreature artifact copy of Devoted Druid, then tap for {G} or {U} and place infinite -1/-1 counters on it without dying." },
    { id: 'bi-hazel-devoted', cards: ["Hazel's Brewmaster", 'Devoted Druid'], results: ['Infinite green mana'], tc: 2, b4: 1, mana: '{3}{B}', prereq: "Devoted Druid in a graveyard when Hazel's Brewmaster enters or attacks.", steps: "Exile Devoted Druid with Hazel's Brewmaster so your Food tokens gain Devoted Druid's abilities as noncreature artifacts, tapping and untapping for infinite {G}." },
    { id: 'bi-scurry-ivy', cards: ['Scurry Oak', 'Ivy Lane Denizen'], results: ['Infinite Creature tokens', 'Infinite +1/+1 counters', 'Infinite ETB'], tc: 2, b4: 1, mana: '{0}', prereq: 'Ivy Lane Denizen on the battlefield when Scurry Oak (or another green creature) enters.', steps: 'Ivy Lane Denizen puts a +1/+1 counter on Scurry Oak, creating a green 1/1 Squirrel token, which triggers Ivy Lane Denizen to put another +1/+1 counter on Scurry Oak infinitely.' },
    { id: 'bi-scurry-rosie', cards: ['Scurry Oak', 'Rosie Cotton of South Lane'], results: ['Infinite Creature tokens', 'Infinite +1/+1 counters', 'Infinite ETB'], tc: 2, b4: 1, mana: '{0}', prereq: 'Scurry Oak on the battlefield when Rosie Cotton enters.', steps: 'Rosie Cotton creates a Food token and puts a +1/+1 counter on Scurry Oak, creating a 1/1 Squirrel token which triggers Rosie Cotton again infinitely.' },
    { id: 'bi-herd-rosie', cards: ['Herd Baloth', 'Rosie Cotton of South Lane'], results: ['Infinite Creature tokens', 'Infinite +1/+1 counters', 'Infinite ETB'], tc: 2, b4: 1, mana: '{0}', prereq: 'Herd Baloth on the battlefield when Rosie Cotton enters.', steps: 'Rosie Cotton creates a Food token and puts a +1/+1 counter on Herd Baloth, creating a 4/4 Beast token which triggers Rosie Cotton infinitely.' },
    { id: 'bi-herd-ivy', cards: ['Herd Baloth', 'Ivy Lane Denizen'], results: ['Infinite Creature tokens', 'Infinite +1/+1 counters', 'Infinite ETB'], tc: 2, b4: 1, mana: '{0}', prereq: 'Ivy Lane Denizen on the battlefield when Herd Baloth enters.', steps: 'Ivy Lane Denizen puts a +1/+1 counter on Herd Baloth, creating a green 4/4 Beast token that triggers Ivy Lane Denizen infinitely.' },
    { id: 'bi-broodscale-blade', cards: ['Basking Broodscale', 'Blade of the Bloodchief'], results: ['Infinite colorless mana', 'Infinite +1/+1 counters', 'Infinite death triggers'], tc: 2, b4: 1, mana: '{1}', prereq: 'Basking Broodscale equipped with Blade of the Bloodchief (+ one initial counter or creature death).', steps: 'Put a +1/+1 counter on Basking Broodscale to create an Eldrazi Spawn; sacrifice the Spawn for {C}, triggering Blade of the Bloodchief to put a +1/+1 counter on Broodscale and create another Spawn infinitely.' },
    { id: 'bi-broodscale-rosie', cards: ['Basking Broodscale', 'Rosie Cotton of South Lane'], results: ['Infinite colorless mana', 'Infinite +1/+1 counters', 'Infinite ETB'], tc: 2, b4: 1, mana: '{0}', prereq: 'Basking Broodscale on the battlefield when Rosie Cotton enters.', steps: 'Rosie Cotton creates a Food and puts a +1/+1 counter on Basking Broodscale, creating an Eldrazi Spawn token that triggers Rosie Cotton again infinitely.' },
    { id: 'bi-broodscale-sadistic', cards: ['Basking Broodscale', 'Sadistic Glee'], results: ['Infinite colorless mana', 'Infinite +1/+1 counters', 'Infinite death triggers'], tc: 2, b4: 1, mana: '{B}', prereq: 'Basking Broodscale enchanted with Sadistic Glee (+ one creature death or Adapt).', steps: 'When an Eldrazi Spawn is sacrificed for {C}, Sadistic Glee puts a +1/+1 counter on Basking Broodscale, creating a fresh Eldrazi Spawn infinitely.' },
    { id: 'bi-priest-staff', cards: ['Priest of Titania', 'Staff of Domination'], results: ['Infinite green mana', 'Infinite lifegain', 'Draw your library'], tc: 2, b4: 1, mana: '{0}', prereq: 'At least 5 Elves on the battlefield; Priest of Titania not summoning sick.', steps: 'Tap Priest of Titania for 5+ {G}, pay {3} and tap Staff of Domination to untap Priest of Titania, and pay {1} to untap Staff of Domination, netting {G}+ per loop before drawing your deck.' },
    { id: 'bi-archdruid-staff', cards: ['Elvish Archdruid', 'Staff of Domination'], results: ['Infinite green mana', 'Infinite lifegain', 'Draw your library'], tc: 2, b4: 1, mana: '{0}', prereq: 'At least 5 Elves you control; Elvish Archdruid not summoning sick.', steps: 'Tap Elvish Archdruid for 5+ {G}, untapping Archdruid ({3}) and Staff of Domination ({1}) for infinite green mana, life, and card draw.' },
    { id: 'bi-marwyn-staff', cards: ['Marwyn, the Nurturer', 'Staff of Domination'], results: ['Infinite green mana', 'Infinite lifegain', 'Draw your library'], tc: 2, b4: 1, mana: '{0}', prereq: 'Marwyn has power 5 or greater and is not summoning sick.', steps: 'Tap Marwyn for 5+ {G}, untapping Marwyn ({3}) and Staff ({1}) for infinite mana and card draw.' },
    { id: 'bi-selvala-staff', cards: ['Selvala, Heart of the Wilds', 'Staff of Domination'], results: ['Infinite colored mana', 'Infinite lifegain', 'Draw your library'], tc: 2, b4: 1, mana: '{G}', prereq: 'You control a creature with power 6 or greater; Selvala not summoning sick.', steps: 'Pay {G} and tap Selvala for 6+ mana, then untap Selvala ({3}) and Staff ({1}) to net mana and draw your library.' },
    { id: 'bi-marwyn-umbral', cards: ['Marwyn, the Nurturer', 'Umbral Mantle'], results: ['Infinite green mana', 'Infinite power/toughness'], tc: 2, b4: 1, mana: '{3}', prereq: 'Marwyn equipped with Umbral Mantle with power 4+ and not summoning sick.', steps: 'Tap Marwyn for 4+ {G}, pay {3} to untap Marwyn via Umbral Mantle giving her +2/+2, then tap for 6+ {G} and repeat for infinite green mana.' },
    { id: 'bi-selvala-umbral', cards: ['Selvala, Heart of the Wilds', 'Umbral Mantle'], results: ['Infinite colored mana', 'Infinite power/toughness'], tc: 2, b4: 1, mana: '{G} + {3}', prereq: 'Selvala equipped with Umbral Mantle; largest creature has power 5+ (or Selvala grows past 4).', steps: 'Activate Selvala for 5+ mana, pay {3} to untap Selvala and give her +2/+2 with Umbral Mantle, growing Selvala into the largest creature for infinite mana.' },
    { id: 'bi-sanctum-pemmins', cards: ['Sanctum Weaver', "Pemmin's Aura"], results: ['Infinite colored mana'], tc: 2, b4: 1, mana: '{U}', prereq: "Sanctum Weaver enchanted with Pemmin's Aura; you control at least 2 enchantments.", steps: "Tap Sanctum Weaver for 2+ mana including {U}, pay {U} to untap Sanctum Weaver via Pemmin's Aura, and repeat." },
    { id: 'bi-sanctum-freed', cards: ['Sanctum Weaver', 'Freed from the Real'], results: ['Infinite colored mana'], tc: 2, b4: 1, mana: '{U}', prereq: 'Sanctum Weaver enchanted with Freed from the Real; you control at least 2 enchantments.', steps: 'Tap Sanctum Weaver for 2+ mana including {U}, then pay {U} to untap it with Freed from the Real.' },
    { id: 'bi-bloom-freed', cards: ['Bloom Tender', 'Freed from the Real'], results: ['Infinite mana'], tc: 2, b4: 1, mana: '{U}', prereq: 'Bloom Tender enchanted with Freed from the Real (giving you at least {U} and {G}).', steps: 'Tap Bloom Tender for {U}{G}+, pay {U} to untap Bloom Tender via Freed from the Real, netting {G}+ per loop.' },
    { id: 'bi-faeburrow-freed', cards: ['Faeburrow Elder', 'Freed from the Real'], results: ['Infinite mana'], tc: 2, b4: 1, mana: '{U}', prereq: 'Faeburrow Elder enchanted with Freed from the Real.', steps: 'Faeburrow Elder sees green, white, and blue permanents to tap for {G}{W}{U}+; pay {U} to untap it infinitely.' },
    { id: 'bi-squirrel-earthcraft', cards: ['Squirrel Nest', 'Earthcraft'], results: ['Infinite Creature tokens', 'Infinite ETB'], tc: 2, b4: 1, mana: '{0}', prereq: 'Earthcraft on the battlefield; Squirrel Nest enchanting a basic land.', steps: 'Tap the enchanted basic land to create a 1/1 Squirrel token, then tap that Squirrel token via Earthcraft to untap the enchanted basic land. Repeat.' },
    { id: 'bi-worldgorger-animate', cards: ['Worldgorger Dragon', 'Animate Dead'], results: ['Infinite colored mana', 'Infinite ETB', 'Infinite landfall'], tc: 2, b4: 1, mana: '{1}{B}', prereq: 'Worldgorger Dragon in graveyard; another creature in any graveyard to end the loop.', steps: 'Cast Animate Dead targeting Worldgorger Dragon. Its ETB exiles all other permanents you control including Animate Dead, sacrificing Dragon and returning your lands untapped; float mana and re-target Dragon, then target another creature to stop.' },
    { id: 'bi-abdel-animate', cards: ["Abdel Adrian, Gorion's Ward", 'Animate Dead'], results: ['Infinite 1/1 Soldier tokens', 'Infinite ETB', 'Infinite mana'], tc: 2, b4: 1, mana: '{1}{B}', prereq: 'Abdel Adrian in graveyard; nonland mana rocks or ETB permanents in play.', steps: 'Animate Dead returns Abdel Adrian; exile Animate Dead (and nonland rocks/permanents) under Abdel to create 1/1 Soldiers, sacrificing Abdel as Animate Dead leaves to return your rocks untapped and re-animate Abdel.' },
    { id: 'bi-abdel-necromancy', cards: ["Abdel Adrian, Gorion's Ward", 'Necromancy'], results: ['Infinite 1/1 Soldier tokens', 'Infinite ETB', 'Infinite mana'], tc: 2, b4: 1, mana: '{2}{B}', prereq: 'Abdel Adrian in graveyard.', steps: 'Cast Necromancy targeting Abdel Adrian; Abdel exiles Necromancy (and any nonland permanents you want to blink) creating 1/1 Soldiers, then dies when Necromancy leaves, returning Necromancy to repeat.' },
    { id: 'bi-leonin-animate', cards: ['Leonin Relic-Warder', 'Animate Dead'], results: ['Infinite ETB', 'Infinite death triggers'], tc: 2, b4: 1, mana: '{1}{B}', prereq: 'Leonin Relic-Warder in graveyard (+ Blood Artist / Zulaport effect to drain).', steps: 'Animate Dead returns Leonin Relic-Warder, which exiles Animate Dead on ETB; Relic-Warder is sacrificed, returning Animate Dead to reanimate Relic-Warder infinitely.' },
    { id: 'bi-karmic-reveillark-seer', cards: ['Karmic Guide', 'Reveillark', 'Viscera Seer'], results: ['Infinite death triggers', 'Infinite ETB', 'Infinite scry'], tc: 3, b4: 0, mana: '{0}', prereq: 'Karmic Guide, Reveillark, and a free sacrifice outlet on the battlefield.', steps: 'Sacrifice Karmic Guide, then sacrifice Reveillark returning Karmic Guide (and another <=2 power creature), which returns Reveillark on ETB. Repeat.' },
    { id: 'bi-saffi-renegade-seer', cards: ['Saffi Eriksdotter', 'Renegade Rallier', 'Viscera Seer'], results: ['Infinite death triggers', 'Infinite ETB', 'Infinite scry'], tc: 3, b4: 0, mana: '{0}', prereq: 'Saffi Eriksdotter, Renegade Rallier, and a free sacrifice outlet on the battlefield.', steps: "Sacrifice Saffi targeting Renegade Rallier, then sacrifice Rallier; Saffi's trigger returns Rallier, whose Revolt ETB returns Saffi. Repeat." },
    { id: 'bi-sun-titan-angelic-goblin', cards: ['Sun Titan', 'Angelic Renewal', 'Goblin Bombardment'], results: ['Infinite damage', 'Infinite death triggers', 'Infinite ETB'], tc: 3, b4: 0, mana: '{0}', prereq: 'All three permanents on the battlefield.', steps: "Sacrifice Sun Titan to Goblin Bombardment to deal 1 damage, sacrifice Angelic Renewal to return Sun Titan, and Sun Titan's ETB returns Angelic Renewal. Repeat." },
    { id: 'bi-sun-titan-gift-bombardment', cards: ['Sun Titan', 'Gift of Immortality', 'Goblin Bombardment'], results: ['Infinite damage', 'Infinite death triggers', 'Infinite ETB'], tc: 3, b4: 0, mana: '{0}', prereq: 'Sun Titan enchanted with Gift of Immortality alongside Goblin Bombardment.', steps: 'Sacrifice Sun Titan to Goblin Bombardment; Gift of Immortality returns Sun Titan, whose ETB re-attaches Gift of Immortality directly from the graveyard to repeat immediately.' },
    { id: 'bi-archangel-spike', cards: ['Archangel of Thune', 'Spike Feeder'], results: ['Infinite lifegain', 'Infinite +1/+1 counters'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both creatures on the battlefield; Spike Feeder has at least one +1/+1 counter.', steps: 'Remove a +1/+1 counter from Spike Feeder to gain 2 life, triggering Archangel of Thune to put a +1/+1 counter on each creature you control (including Spike Feeder). Repeat.' },
    { id: 'bi-heliod-spike', cards: ['Heliod, Sun-Crowned', 'Spike Feeder'], results: ['Infinite lifegain'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both on the battlefield; Spike Feeder has at least two +1/+1 counters.', steps: 'Remove a +1/+1 counter from Spike Feeder to gain 2 life, triggering Heliod to put a +1/+1 counter back onto Spike Feeder.' },
    { id: 'bi-dina-bloodthirsty', cards: ['Dina, Soul Steeper', 'Bloodthirsty Conqueror'], results: ['Infinite lifeloss', 'Infinite lifegain', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both creatures on the battlefield; gain 1 life or deal 1 damage to an opponent.', steps: 'Lifegain triggers Dina to drain opponents, which triggers Bloodthirsty Conqueror to gain life, looping until all opponents hit 0 life.' },
    { id: 'bi-enduring-bloodthirsty', cards: ['Enduring Tenacity', 'Bloodthirsty Conqueror'], results: ['Infinite lifeloss', 'Infinite lifegain', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both permanents on the battlefield; gain life or cause an opponent to lose life.', steps: 'Enduring Tenacity and Bloodthirsty Conqueror trigger off each other indefinitely until opponents lose the game.' },
    { id: 'bi-marauding-polyraptor', cards: ['Marauding Raptor', 'Polyraptor'], results: ['Infinite Creature tokens', 'Infinite power'], tc: 2, b4: 0, req: 'Impact Tremors or removal spell (draws game if uninterrupted)', mana: '{6}{G}{G}', prereq: 'Marauding Raptor on the battlefield; cast Polyraptor (+ ping payoff or removal to end mandatory loop).', steps: 'Polyraptor enters, Marauding Raptor deals 2 damage to it, Enrage creates a token copy of Polyraptor, repeating endlessly until opponents die or Marauding Raptor is removed.' },
    { id: 'bi-kodama-simic-scute', cards: ['Kodama of the East Tree', 'Simic Growth Chamber', 'Scute Swarm'], results: ['Infinite landfall', 'Infinite Creature tokens'], tc: 3, b4: 0, mana: '{0}', prereq: 'Kodama and Scute Swarm on the battlefield; Simic Growth Chamber in hand.', steps: "Play Simic Growth Chamber returning itself to hand and creating a Scute Swarm token; Kodama's trigger puts Simic Growth Chamber (0 MV) back onto the battlefield infinitely." },
    { id: 'bi-kodama-golgari-tireless', cards: ['Kodama of the East Tree', 'Golgari Rot Farm', 'Tireless Provisioner'], results: ['Infinite Treasure tokens', 'Infinite Food tokens', 'Infinite landfall'], tc: 3, b4: 0, mana: '{0}', prereq: 'Kodama and Tireless Provisioner on the battlefield; Golgari Rot Farm in hand.', steps: 'Put Golgari Rot Farm into play returning itself to hand; Tireless Provisioner creates a Treasure token, triggering Kodama to put Golgari Rot Farm back into play infinitely.' },
    { id: 'bi-najeela-derevi', cards: ['Najeela, the Blade-Blossom', 'Derevi, Empyrial Tactician'], results: ['Infinite combat phases', 'Infinite Warrior tokens'], tc: 2, b4: 1, mana: '{0}', prereq: 'Unblocked attackers that deal combat damage alongside permanents producing {W}{U}{B}{R}{G}.', steps: 'Deal combat damage with creatures so Derevi untaps permanents producing {W}{U}{B}{R}{G}, then activate Najeela for infinite combat steps.' },
    { id: 'bi-najeela-druids-repo', cards: ['Najeela, the Blade-Blossom', "Druids' Repository"], results: ['Infinite combat phases', 'Infinite Warrior tokens'], tc: 2, b4: 1, mana: '{0}', prereq: "Attack with at least 5 creatures with Najeela and Druids' Repository on the battlefield.", steps: "Attacking with 5+ creatures puts 5+ charge counters on Druids' Repository; remove 5 counters for {W}{U}{B}{R}{G} to activate Najeela for infinite combats." },
    { id: 'bi-hellkite-ventmaw', cards: ['Hellkite Charger', 'Savage Ventmaw'], results: ['Infinite combat phases'], tc: 2, b4: 0, req: '1 extra mana source', mana: '{5}{R}{R}', prereq: 'Both Dragons able to attack safely and 1 land producing {1}.', steps: "Attack with Savage Ventmaw adding {R}{R}{R}{G}{G}{G} and pay {5}{R}{R} for Hellkite Charger's extra combat trigger." },
    { id: 'bi-narset-windfall', cards: ['Narset, Parter of Veils', 'Windfall'], results: ['Asymmetric hand lock'], tc: 2, b4: 0, mana: '{2}{U}', prereq: 'Narset on the battlefield; cast Windfall.', steps: 'All players discard their hands; you draw up to the highest discarded hand size while Narset restricts each opponent to drawing at most 1 card.' },
    { id: 'bi-kci-trawler-retriever', cards: ['Krark-Clan Ironworks', 'Scrap Trawler', 'Myr Retriever'], results: ['Infinite colorless mana', 'Infinite death triggers', 'Infinite artifact ETB'], tc: 3, b4: 0, req: '0/1-MV artifact (e.g. Sol Ring / Mox)', mana: '{0}', prereq: 'KCI, Scrap Trawler, Myr Retriever, and a 1-MV + 0-MV artifact.', steps: 'Sacrifice artifacts to KCI for {C}{C} each, chaining Scrap Trawler and Myr Retriever LTB triggers to recur the entire chain with net positive colorless mana.' },
    { id: 'bi-thopter-sword-urza', cards: ['Thopter Foundry', 'Sword of the Meek', 'Urza, Lord High Artificer'], results: ['Infinite 1/1 Thopter tokens', 'Infinite lifegain', 'Infinite blue mana', 'Play your library'], tc: 3, b4: 0, mana: '{1}', prereq: 'Thopter Foundry and Urza on the battlefield; Sword of the Meek in play or graveyard.', steps: 'Sacrifice Sword of the Meek to Thopter Foundry for {1} to gain 1 life and create a 1/1 Thopter; Sword returns attached to the Thopter, then tap Sword and the Thopter via Urza for {U}{U} to repeat infinitely.' },
    { id: 'bi-thopter-sword-ashnod', cards: ['Thopter Foundry', 'Sword of the Meek', "Ashnod's Altar"], results: ['Infinite colorless mana', 'Infinite lifegain', 'Infinite 1/1 Thopter tokens'], tc: 3, b4: 0, mana: '{1}', prereq: "Thopter Foundry and Ashnod's Altar in play; Sword of the Meek in play or graveyard.", steps: "Pay {1} and sac Sword of the Meek to Thopter Foundry creating a 1/1 Thopter and returning Sword; sac the Thopter to Ashnod's Altar for {C}{C} to net mana, life, and tokens." },
    { id: 'bi-valley-retraction-sol', cards: ['Valley Floodcaller', 'Retraction Helix', 'Sol Ring'], results: ['Infinite colorless mana', 'Infinite power/toughness', 'Infinite storm'], tc: 3, b4: 0, mana: '{U}', prereq: 'Valley Floodcaller not summoning sick; cast Retraction Helix targeting it.', steps: 'Tap Sol Ring for {C}{C}, tap Valley Floodcaller to bounce Sol Ring to hand, then cast Sol Ring for {1} triggering Valley Floodcaller to untap itself and grow +1/+1 infinitely.' },
    { id: 'bi-jeskai-ascendancy-retraction', cards: ['Jeskai Ascendancy', 'Retraction Helix', 'Lotus Petal'], results: ['Infinite loot', 'Infinite power/toughness', 'Infinite storm'], tc: 3, b4: 0, req: 'Any non-summoning-sick creature', mana: '{U}', prereq: 'Jeskai Ascendancy and a creature on the battlefield.', steps: 'Cast Retraction Helix on your creature, tap it to bounce Lotus Petal, then recast Lotus Petal triggering Jeskai Ascendancy to untap your team, pump +1/+1, and loot through your deck.' },
    { id: 'bi-acererak-aluren', cards: ['Acererak the Archlich', 'Aluren'], results: ['Infinite venture into the dungeon', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Aluren on the battlefield; Acererak in hand and Tomb of Annihilation not completed.', steps: 'Cast Acererak for free via Aluren, venturing into Lost Mine of Phandelver and returning Acererak to your hand to drain all opponents out.' },
    { id: 'bi-acererak-rooftop', cards: ['Acererak the Archlich', 'Rooftop Storm'], results: ['Infinite venture into the dungeon', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Rooftop Storm on the battlefield; Acererak in hand and Tomb of Annihilation not completed.', steps: 'Cast Acererak (a Zombie) for {0} via Rooftop Storm, venturing into Lost Mine of Phandelver and returning Acererak to hand infinitely.' },
    { id: 'bi-kiki-bell-ringer', cards: ['Kiki-Jiki, Mirror Breaker', 'Village Bell-Ringer'], results: ['Infinite Creature tokens with haste', 'Infinite untaps', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both creatures on the battlefield; Kiki-Jiki untapped.', steps: 'Tap Kiki-Jiki to create a hasty copy of Village Bell-Ringer, whose ETB untaps all creatures you control including Kiki-Jiki. Repeat and attack.' },
    { id: 'bi-splinter-bell-ringer', cards: ['Splinter Twin', 'Village Bell-Ringer'], results: ['Infinite Creature tokens with haste', 'Infinite untaps', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Village Bell-Ringer enchanted with Splinter Twin and not summoning sick.', steps: 'Tap Village Bell-Ringer to create a hasty copy of itself, untapping all creatures you control on ETB. Repeat.' },
    { id: 'bi-dualcaster-heat-shimmer', cards: ['Dualcaster Mage', 'Heat Shimmer'], results: ['Infinite Creature tokens with haste', 'Win the game'], tc: 2, b4: 1, mana: '{2}{R} + {1}{R}{R}', prereq: 'At least one creature on the battlefield.', steps: 'Cast Heat Shimmer targeting a creature; hold priority and flash in Dualcaster Mage copying Heat Shimmer targeting Dualcaster Mage for infinite hasty 2/2 mages.' },
    { id: 'bi-dualcaster-electroduplicate', cards: ['Dualcaster Mage', 'Electroduplicate'], results: ['Infinite Creature tokens with haste', 'Win the game'], tc: 2, b4: 1, mana: '{2}{R} + {1}{R}{R}', prereq: 'At least one creature you control on the battlefield.', steps: 'Cast Electroduplicate targeting a creature you control; hold priority and flash in Dualcaster Mage copying Electroduplicate targeting Dualcaster Mage infinitely.' },
    { id: 'bi-jace-consultation', cards: ['Jace, Wielder of Mysteries', 'Demonic Consultation'], results: ['Win the game'], tc: 2, b4: 1, mana: '{1}{U}{U}{U} + {B}', prereq: 'Both spells resolvable.', steps: 'With Jace on the battlefield, cast Demonic Consultation naming a card not in your deck to exile your library, then activate Jace (+1) to draw from an empty library and win.' },
    { id: 'bi-labman-consultation', cards: ['Laboratory Maniac', 'Demonic Consultation'], results: ['Win the game'], tc: 2, b4: 0, req: 'Any draw effect', mana: '{2}{U} + {B}', prereq: 'Laboratory Maniac on the battlefield + a card draw effect.', steps: 'Exile your library with Demonic Consultation naming a card not in your deck, then draw a card to win via Laboratory Maniac.' },
    { id: 'bi-mind-over-matter-bell', cards: ['Mind Over Matter', 'Temple Bell'], results: ['Draw your library'], tc: 2, b4: 0, req: 'Shuffle titan (e.g. Kozilek) for infinite opponent draw', mana: '{0}', prereq: 'Mind Over Matter and Temple Bell on the battlefield.', steps: 'Tap Temple Bell so each player draws a card, then discard that card (or an Eldrazi shuffle titan) to Mind Over Matter to untap Temple Bell and repeat.' },
    { id: 'bi-red-terror-all-will', cards: ['The Red Terror', 'All Will Be One'], results: ['Infinite damage', 'Infinite +1/+1 counters', 'Win the game'], tc: 2, b4: 1, mana: '{0}', prereq: 'Both permanents on the battlefield; deal 1 red damage to an opponent or permanent.', steps: 'Red damage triggers The Red Terror to get a +1/+1 counter, triggering All Will Be One to deal 1 red damage to an opponent, re-triggering The Red Terror infinitely.' },
    { id: 'bi-temur-great-whale', cards: ['Temur Sabertooth', 'Great Whale'], results: ['Infinite colored mana', 'Infinite ETB'], tc: 2, b4: 1, mana: '{1}{G} + {5}{U}{U}', prereq: 'Seven lands you control tap for at least 9 mana including {U}{U}{G}.', steps: 'Tap seven lands for 9+ mana, pay {1}{G} to bounce Great Whale with Temur Sabertooth, and recast Great Whale to untap seven lands infinitely.' }
  ];

  const state = {
    bridge: null,
    serverOnline: true,
    connectivityProber: null,
    ready: false,
    partial: false,
    hibernated: false,
    combosHibernated: false,
    wasBootedOnce: false,
    wakePromise: null,
    syncing: false,
    syncPromise: null,
    bootPromise: null,
    cards: [],
    byName: new Map(),
    meta: null,
    combosReady: false,
    combosSyncing: false,
    combosSyncMsg: '',
    comboData: null,
    combosByCardIdx: new Map(),
    comboCardIdxByLower: new Map(),
    vendorPrices: null, // lazy { meta, cards, prints } loaded ONLY when user switches away from TCGplayer
    vendorPricesSyncing: false,
    vendorPricesPromise: null,
    liveScryfallPrices: new Map(), // normCardKey -> { usd, usdFoil, eur, eurFoil } hydrated via /cards/collection or print picker
    printingsCache: new Map(), // normCardKey -> Array of normalized Scryfall paper printings (LRU capped at 40)
    setNamesByCode: new Map(), // lowercase set code -> full set name (from sets-slim.json)
    combosWakePromise: null,
    lastSorted: [],
    pageOffset: 0,
    progressListeners: new Set(),
    syncBannerListeners: new Set(),
    lastSyncBanner: null
  };

  function indexSetsMap(sets) {
    if (!Array.isArray(sets)) return;
    for (let i = 0; i < sets.length; i++) {
      const s = sets[i];
      if (s && s.code && s.name) {
        state.setNamesByCode.set(String(s.code).toLowerCase(), String(s.name));
      }
    }
  }

  function emitProgress(msg) {
    state.progressListeners.forEach((fn) => {
      try { fn(msg); } catch (_) {}
    });
  }

  function emitSyncBanner(info) {
    state.lastSyncBanner = info ? { ...info } : null;
    state.syncBannerListeners.forEach((fn) => {
      try { fn(state.lastSyncBanner); } catch (_) {}
    });
  }

  async function readJsonWithProgress(res, onProgress) {
    if (!res.body || typeof res.body.getReader !== 'function') {
      return await res.json();
    }
    const contentLength = Number(res.headers.get('content-length') || 0);
    const enc = res.headers.get('content-encoding') || '';
    const totalBytes = (!enc && Number.isFinite(contentLength) && contentLength > 0) ? contentLength : 0;
    const reader = res.body.getReader();
    const chunks = [];
    let loadedBytes = 0;
    const startMs = Date.now();
    let lastEmit = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loadedBytes += value.byteLength;
      const now = Date.now();
      if (now - lastEmit >= 250) {
        lastEmit = now;
        const elapsedSec = Math.max(0.25, (now - startMs) / 1000);
        const speed = loadedBytes / elapsedSec;
        const pct = totalBytes > 0 ? Math.min(99, Math.round((loadedBytes / totalBytes) * 100)) : null;
        const etaSec = (totalBytes > 0 && speed > 0)
          ? Math.max(1, Math.round((totalBytes - loadedBytes) / speed))
          : null;
        onProgress({ loadedBytes, totalBytes, pct, etaSec });
      }
    }
    const merged = new Uint8Array(loadedBytes);
    let off = 0;
    for (let i = 0; i < chunks.length; i++) {
      merged.set(chunks[i], off);
      off += chunks[i].byteLength;
    }
    const text = new TextDecoder('utf-8').decode(merged);
    return JSON.parse(text);
  }

  async function loadStarterRampMV1to3() {
    if (state.ready || !navigator.onLine) return false;
    try {
      const q = encodeURIComponent('f:commander (mv>=1 mv<=3) (o:"add {" or (o:"search your library" o:"land" o:"onto the battlefield") or o:"treasure token")');
      const res = await scryfallFetch(`https://api.scryfall.com/cards/search?q=${q}&order=edhrec`);
      if (!res.ok) return false;
      const data = await res.json();
      if (!Array.isArray(data.data) || !data.data.length) return false;
      // Full database may have finished downloading while Scryfall responded
      if (state.ready && !state.partial) return false;
      const starter = data.data
        .filter((c) => c && c.name && !/^A-/.test(c.name) && c.set_type !== 'alchemy')
        .map((c) => compactFromRawScryfall(c));
      if (!starter.length || (state.ready && !state.partial)) return false;
      loadIntoMemory(starter, {
        schemaVersion: 4,
        count: starter.length,
        updatedAt: new Date().toISOString().slice(0, 10),
        partial: true
      }, { isPartial: true });
      emitProgress(`Ramp MV 1–3 ready (${starter.length} staples) — downloading full card database…`);
      if (state.bridge?.ui?.hasSearched) {
        state.bridge.runSearch?.(false);
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function expandImg(u) {
    if (!u || typeof u !== 'string') return null;
    const full = u.startsWith('~') ? IMG_PREFIX + u.slice(1) : u;
    return /^https:\/\/(cards|api|svgs)\.scryfall\.io\//i.test(full) || /^https:\/\/api\.scryfall\.com\//i.test(full) ? full : null;
  }

  function cardHasSet(c, setCodeLower) {
    if (c._ss) return c._ss.includes(',' + setCodeLower + ',');
    return (c.set || '').toLowerCase() === setCodeLower;
  }

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;

  // Shared prototype for hydrated cards: eliminates ~196,000 eager URL/wrapper allocations on boot (-25 MB V8 heap)
  const CardProto = {
    get set_name() {
      return this._sn || state.setNamesByCode.get((this.set || '').toLowerCase()) || '';
    },
    set set_name(v) {
      this._sn = v || '';
    },
    get scryfall_uri() {
      return this.id ? `https://scryfall.com/card/${encodeURIComponent(String(this.set || ''))}/${encodeURIComponent(String(this.id))}?utm_source=edhlite` : '';
    },
    get prices() {
      if (!this._pricesCache) {
        this._pricesCache = { usd: this._usdNum !== null ? String(this._usdNum) : null };
      }
      return this._pricesCache;
    },
    set prices(v) {
      this._pricesCache = v;
      this._usdNum = v?.usd != null && !Number.isNaN(Number(v.usd)) ? Number(v.usd) : null;
    },
    get image_uris() {
      if (this._imgCache !== undefined) return this._imgCache;
      let art = this._ia ? expandImg(this._ia) : null;
      let grid = this._ig ? expandImg(this._ig) : null;
      if (!art && !grid && this._stdImg && this.id) {
        const pfx = `${this.id[0]}/${this.id[1]}/${this.id}.webp`;
        art = `${IMG_PREFIX}art/front/${pfx}`;
        grid = `${IMG_PREFIX}grid/front/${pfx}`;
      }
      this._imgCache = (art || grid) ? { art, grid, art_crop: art, normal: grid } : null;
      return this._imgCache;
    }
  };

  function slimCardsForLocalIDB(cardsArr) {
    if (!Array.isArray(cardsArr)) return [];
    const out = new Array(cardsArr.length);
    for (let i = 0; i < cardsArr.length; i++) {
      const r = cardsArr[i];
      if (!r || typeof r !== 'object') { out[i] = r; continue; }
      const id = String(r.i || '');
      const hasFaces = Array.isArray(r.f) && r.f.length > 0;
      const isUuid = UUID_RE.test(id);
      let ia = typeof r.ia === 'string' ? r.ia.split('?')[0] : undefined;
      let ig = typeof r.ig === 'string' ? r.ig.split('?')[0] : undefined;
      if (!hasFaces && isUuid) {
        const stdA = `~art/front/${id[0]}/${id[1]}/${id}.webp`;
        const stdG = `~grid/front/${id[0]}/${id[1]}/${id}.webp`;
        if ((!ia || ia === stdA) && (!ig || ig === stdG)) {
          ia = undefined;
          ig = undefined;
        }
      }
      const sLow = String(r.s || '').toLowerCase();
      const ssClean = (r.ss && String(r.ss).toLowerCase() !== sLow) ? r.ss : undefined;
      const snClean = (r.sn && state.setNamesByCode.get(sLow) === r.sn) ? undefined : (r.sn || undefined);
      let facesClean = undefined;
      if (hasFaces) {
        facesClean = r.f.map((f) => {
          const fia = typeof f.ia === 'string' ? f.ia.split('?')[0] : undefined;
          const fig = typeof f.ig === 'string' ? f.ig.split('?')[0] : undefined;
          const fc = { n: f.n };
          if (f.m) fc.m = f.m;
          if (f.t) fc.t = f.t;
          if (f.o) fc.o = f.o;
          if (f.pw !== undefined) fc.pw = f.pw;
          if (f.to !== undefined) fc.to = f.to;
          if (f.ly !== undefined) fc.ly = f.ly;
          if (f.ar) fc.ar = f.ar;
          if (fia) fc.ia = fia;
          if (fig) fc.ig = fig;
          return fc;
        });
      }
      const rec = { i: id, n: r.n };
      if (r.m) rec.m = r.m;
      if (r.v) rec.v = r.v;
      if (r.t) rec.t = r.t;
      if (r.o) rec.o = r.o;
      if (r.c) rec.c = r.c;
      if (r.d) rec.d = r.d;
      if (r.p) rec.p = r.p;
      if (r.r && r.r !== 'c') rec.r = r.r;
      if (r.s) rec.s = r.s;
      if (ssClean) rec.ss = ssClean;
      if (snClean) rec.sn = snClean;
      if (r.rd) rec.rd = r.rd;
      if (typeof r.er === 'number') rec.er = r.er;
      if (r.pw !== undefined) rec.pw = r.pw;
      if (r.to !== undefined) rec.to = r.to;
      if (r.ly !== undefined) rec.ly = r.ly;
      if (r.ar) rec.ar = r.ar;
      if (r.u !== undefined && r.u !== null) rec.u = r.u;
      if (r.gc) rec.gc = 1;
      if (ia) rec.ia = ia;
      if (ig) rec.ig = ig;
      if (facesClean) rec.f = facesClean;
      out[i] = rec;
    }
    return out;
  }

  function hydrateCard(r) {
    if (r.name && !r.n) {
      if (!r._nameLower) {
        const fullO = r.oracle_text || (Array.isArray(r.card_faces) ? r.card_faces.map((f) => f.oracle_text || '').filter(Boolean).join('\n//\n') : '');
        r._nameLower = (r.name || '').toLowerCase();
        r._frontLower = r._nameLower.includes('//') ? r._nameLower.split('//')[0].trim() : r._nameLower;
        r._typeLower = (r.type_line || '').toLowerCase();
        r._oracleLower = fullO.toLowerCase();
        r._usdNum = r.prices?.usd != null ? Number(r.prices.usd) : null;
        r._powNum = r.power != null && !Number.isNaN(Number(r.power)) ? Number(r.power) : null;
        r._touNum = r.toughness != null && !Number.isNaN(Number(r.toughness)) ? Number(r.toughness) : null;
        r._ss = r.set ? ',' + String(r.set).toLowerCase() + ',' : '';
      }
      return r;
    }

    const hasFaces = Array.isArray(r.f) && r.f.length > 0;
    const faces = hasFaces
      ? r.f.map((f) => {
          const fa = expandImg(f.ia);
          const fg = expandImg(f.ig);
          return {
            name: f.n || '',
            mana_cost: f.m || '',
            type_line: f.t || '',
            oracle_text: f.o || '',
            power: f.pw ?? null,
            toughness: f.to ?? null,
            loyalty: f.ly ?? null,
            artist: f.ar || '',
            image_uris: (fa || fg) ? { art: fa, grid: fg, art_crop: fa, normal: fg } : null
          };
        })
      : null;

    const fullOracle = r.o || (faces ? faces.map((f) => f.oracle_text).filter(Boolean).join('\n//\n') : '');
    const nameStr = r.n || '';
    const nameLow = nameStr.toLowerCase();
    const ssRaw = r.ss ? ',' + r.ss.toLowerCase() + ',' : (r.s ? ',' + String(r.s).toLowerCase() + ',' : '');
    const idStr = r.i || '';

    const card = Object.create(CardProto);
    card.id = idStr;
    card.name = nameStr;
    card.mana_cost = r.m || (faces && faces[0] ? faces[0].mana_cost : '');
    card.cmc = typeof r.v === 'number' ? r.v : 0;
    card.type_line = r.t || '';
    card.oracle_text = fullOracle;
    card.colors = r.c ? r.c.split('') : [];
    card.color_identity = r.d ? r.d.split('') : [];
    card.produced_mana = r.p ? r.p.split('') : [];
    card.rarity = RARITY_MAP[r.r || 'c'] || r.r || 'common';
    card.set = r.s || '';
    card._sn = r.sn || '';
    card.released_at = r.rd || '';
    card.edhrec_rank = typeof r.er === 'number' ? r.er : null;
    card.power = r.pw ?? (faces && faces[0] ? faces[0].power : null);
    card.toughness = r.to ?? (faces && faces[0] ? faces[0].toughness : null);
    card.loyalty = r.ly ?? (faces && faces[0] ? faces[0].loyalty : null);
    card.artist = r.ar || (faces && faces[0] ? faces[0].artist : '');
    card.game_changer = Boolean(r.gc);
    card.card_faces = faces;
    card._ia = r.ia || '';
    card._ig = r.ig || '';
    card._stdImg = Boolean(!r.ia && !r.ig && !hasFaces && UUID_RE.test(idStr));
    card._imgCache = undefined;
    card._pricesCache = null;
    card._nameLower = nameLow;
    card._frontLower = nameLow.includes('//') ? nameLow.split('//')[0].trim() : nameLow;
    card._typeLower = (r.t || '').toLowerCase();
    card._oracleLower = fullOracle.toLowerCase();
    card._usdNum = r.u != null ? Number(r.u) : null;
    card._powNum = r.pw != null && !Number.isNaN(Number(r.pw)) ? Number(r.pw) : null;
    card._touNum = r.to != null && !Number.isNaN(Number(r.to)) ? Number(r.to) : null;
    card._ss = ssRaw;
    return card;
  }

  function compactFromRawScryfall(c) {
    const pick = (u, k1, k2, k3) => {
      const raw = u?.[k1] || u?.[k2] || u?.[k3] || '';
      return raw.startsWith(IMG_PREFIX) ? '~' + raw.slice(IMG_PREFIX.length) : (raw || undefined);
    };
    const faces = Array.isArray(c.card_faces) && c.card_faces.length > 1
      ? c.card_faces.map((f) => ({
          n: f.name,
          m: f.mana_cost || undefined,
          t: f.type_line || undefined,
          o: f.oracle_text || undefined,
          pw: f.power ?? undefined,
          to: f.toughness ?? undefined,
          ly: f.loyalty ?? undefined,
          ar: f.artist || undefined,
          ia: pick(f.image_uris, 'art', 'art_crop', 'small'),
          ig: pick(f.image_uris, 'grid', 'normal', 'jpeg')
        }))
      : undefined;

    return {
      i: c.id,
      n: c.name,
      m: c.mana_cost || undefined,
      v: typeof c.cmc === 'number' ? c.cmc : 0,
      t: c.type_line || '',
      o: c.oracle_text || undefined,
      c: Array.isArray(c.colors) && c.colors.length ? c.colors.join('') : undefined,
      d: Array.isArray(c.color_identity) && c.color_identity.length ? c.color_identity.join('') : undefined,
      p: Array.isArray(c.produced_mana) && c.produced_mana.length ? c.produced_mana.join('') : undefined,
      r: (c.rarity || 'c')[0],
      s: c.set || '',
      ss: c.set || undefined,
      sn: c.set_name || '',
      rd: c.released_at || '',
      er: typeof c.edhrec_rank === 'number' ? c.edhrec_rank : undefined,
      pw: c.power ?? undefined,
      to: c.toughness ?? undefined,
      ly: c.loyalty ?? undefined,
      ar: c.artist || undefined,
      u: c.prices?.usd ? Number(c.prices.usd) : (c.prices?.usd_foil ? Number(c.prices.usd_foil) : undefined),
      gc: c.game_changer ? 1 : undefined,
      ia: pick(c.image_uris, 'art', 'art_crop', 'small'),
      ig: pick(c.image_uris, 'grid', 'normal', 'jpeg'),
      f: faces
    };
  }

  // IndexedDB helpers (pooled singleton connection + transparent gzip Uint8Array compression to eliminate UTF-16 string doubling)
  let sharedDbPromise = null;

  function openDB() {
    if (sharedDbPromise) return sharedDbPromise;
    sharedDbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE_NAME)) {
          req.result.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          try { db.close(); } catch (_) {}
          sharedDbPromise = null;
        };
        db.onclose = () => { sharedDbPromise = null; };
        resolve(db);
      };
      req.onerror = () => {
        sharedDbPromise = null;
        reject(req.error);
      };
      req.onblocked = () => { sharedDbPromise = null; };
    });
    return sharedDbPromise;
  }

  async function idbGet(key) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbSet(key, val) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      if (val === null || val === undefined) tx.objectStore(STORE_NAME).delete(key);
      else tx.objectStore(STORE_NAME).put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function idbReadJson(key) {
    const raw = await idbGet(key);
    if (!raw) return { data: null, format: 'empty' };
    if (raw instanceof Uint8Array || raw instanceof ArrayBuffer) {
      const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      if (bytes.byteLength < 2) return { data: null, format: 'empty' };
      // Backward-compatible read path if any client previously stored a gzipped Uint8Array
      if (bytes[0] === 0x1f && bytes[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
        const ds = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
        const data = await new Response(ds).json();
        return { data, format: 'gzip' };
      }
      return { data: JSON.parse(new TextDecoder().decode(bytes)), format: 'utf8' };
    }
    if (typeof raw === 'string' && raw.length > 2) {
      return { data: JSON.parse(raw), format: 'string' };
    }
    if (typeof raw === 'object') {
      return { data: raw, format: 'object' };
    }
    return { data: null, format: 'empty' };
  }

  // Cold-boot critical path (cards_json_v2): flat slimmed JSON string (~100ms cold boot, zero inflate/TextDecoder CPU)
  async function idbWriteJsonFlat(key, obj) {
    const jsonStr = typeof obj === 'string' ? obj : JSON.stringify(obj);
    await idbSet(key, jsonStr);
  }

  // Lazy stores (combos_json_v2, prices_json_v1): uncompressed UTF-8 Uint8Array (zero zlib CPU + avoids 2x UTF-16 expansion on WebKit SQLite)
  async function idbWriteJsonUtf8(key, obj) {
    const jsonStr = typeof obj === 'string' ? obj : JSON.stringify(obj);
    if (typeof TextEncoder !== 'undefined') {
      await idbSet(key, new TextEncoder().encode(jsonStr));
      return;
    }
    await idbSet(key, jsonStr);
  }

  function cardsNeedCompaction(cardsArr, format) {
    if (!Array.isArray(cardsArr) || !cardsArr.length) return false;
    if (format !== 'string') return true;
    for (let i = 0, lim = Math.min(cardsArr.length, 20); i < lim; i++) {
      const c = cardsArr[i];
      if (c && (!Array.isArray(c.f) || !c.f.length) && UUID_RE.test(String(c.i || ''))) {
        return Boolean(c.ia || c.ig);
      }
    }
    return false;
  }

  function combosNeedCompaction(comboPayload, format) {
    if (!comboPayload || !Array.isArray(comboPayload.combos) || !comboPayload.combos.length) return false;
    if (format !== 'utf8') return true;
    return !Array.isArray(comboPayload.combos[0]);
  }

  function requestPersistentStorage() {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().catch(() => {});
    }
  }

  function resolveCandidateUrls(fileName) {
    const urls = [
      `https://raw.githubusercontent.com/JoshIsNotHere-branch/edh-lite/card-data/${fileName}`
    ];
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      urls.push(`./${fileName}`);
    }
    const host = location.hostname;
    if (host.endsWith('.github.io')) {
      const owner = host.replace(/\.github\.io$/, '');
      const parts = location.pathname.split('/').filter(Boolean);
      const repo = (parts.length && !parts[0].endsWith('.html')) ? parts[0] : `${owner}.github.io`;
      const dynamicUrl = `https://raw.githubusercontent.com/${owner}/${repo}/card-data/${fileName}`;
      if (!urls.includes(dynamicUrl)) urls.unshift(dynamicUrl);
    }
    return urls;
  }

  let paperBackfillRunning = false;

  function needsMtgoSetPaperBackfill() {
    if (!state.ready) return false;
    if ((state.meta?.schemaVersion || 0) >= 3 && state.byName.has('underground sea') && state.byName.has('demonic consultation')) {
      return false;
    }
    return !state.byName.has('underground sea') || !state.byName.has('demonic consultation');
  }

  async function backfillMissingPaperClassics() {
    if (paperBackfillRunning || !navigator.onLine || !state.ready) return;
    if (!needsMtgoSetPaperBackfill()) return;
    paperBackfillRunning = true;
    try {
      // Every paper Commander card whose Scryfall oracle_cards printing came from an MTGO reprint set (VMA, ME1-ME4, TPR, PZ1, PZ2, TD0, TD2) — covers all 10 ABUR duals (Underground Sea, etc.), Reserve List staples, and vintage paper cards
      const q = encodeURIComponent('f:commander game:paper (in:vma or in:me1 or in:me2 or in:me3 or in:me4 or in:tpr or in:pz1 or in:pz2 or is:reserved)');
      let nextUrl = `https://api.scryfall.com/cards/search?q=${q}&unique=cards`;
      const addedCompact = [];
      let pages = 0;
      while (nextUrl && pages < 12) {
        pages++;
        const res = await scryfallFetch(nextUrl);
        if (!res.ok) break;
        const data = await res.json();
        (data.data || []).forEach((raw) => {
          const low = String(raw.name || '').toLowerCase();
          if (!state.byName.has(low)) {
            const comp = compactFromRawScryfall(raw);
            addedCompact.push(comp);
            const hyd = hydrateCard(comp);
            state.cards.push(hyd);
            state.byName.set(hyd._nameLower, hyd);
            if (hyd._frontLower !== hyd._nameLower) state.byName.set(hyd._frontLower, hyd);
          }
        });
        nextUrl = data.has_more ? data.next_page : null;
      }
      if (addedCompact.length) {
        try {
          const { data: existingArr } = await idbReadJson('cards_json_v2');
          if (Array.isArray(existingArr)) {
            await idbWriteJsonFlat('cards_json_v2', slimCardsForLocalIDB(existingArr.concat(addedCompact)));
          } else {
            const legacyArr = await idbGet('cards_v1');
            if (Array.isArray(legacyArr)) {
              await idbWriteJsonFlat('cards_json_v2', slimCardsForLocalIDB(legacyArr.concat(addedCompact)));
              await idbSet('cards_v1', null).catch(() => {});
            }
          }
        } catch (_) {}
        updateStatusUI();
        if (state.bridge?.ui?.hasSearched) {
          state.bridge.runSearch(false);
        }
        state.bridge?.refreshAllViews?.();
      }
    } catch (_) {
    } finally {
      paperBackfillRunning = false;
    }
  }

  function loadIntoMemory(compactCards, meta, opts = {}) {
    const isWake = Boolean(opts && opts.isWake);
    const isPartial = Boolean(opts && opts.isPartial);
    const len = compactCards.length;
    const arr = new Array(len);
    state.byName.clear();
    for (let i = 0; i < len; i++) {
      const c = hydrateCard(compactCards[i]);
      arr[i] = c;
      state.byName.set(c._nameLower, c);
      if (c._frontLower !== c._nameLower) state.byName.set(c._frontLower, c);
    }
    state.cards = arr;
    state.meta = meta || { count: arr.length, updatedAt: new Date().toISOString().slice(0, 10) };
    state.partial = isPartial;
    state.ready = arr.length > 0;
    state.hibernated = false;
    state.wasBootedOnce = state.wasBootedOnce || (state.ready && !isPartial);
    if (!isPartial) {
      upgradeSavedDeckImages(isWake);
    } else if (state.bridge?.refreshAllViews) {
      state.bridge.refreshAllViews();
    }
    updateStatusUI();
    if (!isPartial && !isWake && needsMtgoSetPaperBackfill()) {
      setTimeout(backfillMissingPaperClassics, 600);
    }
    if (!isPartial && !isWake && !state.bridge?.shouldThrottleMemory?.()) {
      setTimeout(autoCacheActiveDeckArt, 18000);
    }
  }

  function upgradeSavedDeckImages(quietWake = false) {
    const b = state.bridge;
    if (!b || !state.ready) return;
    let touched = false;
    (b.appState?.decks || []).forEach((deck) => {
      deck.commanders.forEach((c, idx) => {
        if (quietWake && typeof c === 'object' && c?.type_line && c?.image_uris) return;
        const cName = typeof c === 'string' ? c : c?.name;
        const hit = findCardByName(cName);
        if (hit) {
          deck.commanders[idx] = b.slimCard ? b.slimCard(hit) : { ...c, ...hit };
          touched = true;
        }
      });
      ['main', 'sideboard'].forEach((k) => {
        (deck[k] || []).forEach((entry) => {
          if (quietWake && entry?.card?.type_line && entry?.card?.image_uris) return;
          const hit = findCardByName(entry.name);
          if (hit) {
            entry.name = hit.name;
            entry.card = b.slimCard ? b.slimCard(hit) : { ...(entry.card || {}), ...hit };
            touched = true;
          }
        });
      });
    });
    if (quietWake) {
      if (touched) b.refreshAllViews?.();
      return;
    }
    if (b.onDatabaseHydrated) {
      b.onDatabaseHydrated(touched);
    } else {
      if (touched) {
        b.applyCommanderColorLock?.(true);
        b.refreshAllViews();
      }
      if (b.activeDeck?.()?.commanders?.length > 0 || b.ui?.hasSearched) {
        b.runSearch?.(false);
      }
    }
  }

  // Quietly warm Cache Storage with artwork for the active deck ONLY (prevents cross-deck 800-cap FIFO eviction churn & double cache.put)
  async function autoCacheActiveDeckArt() {
    const b = state.bridge;
    if (!b || !navigator.onLine || !('caches' in window)) return;
    if (state.hibernated || document.visibilityState === 'hidden' || b.shouldThrottleMemory?.()) return;
    try {
      const d = b.activeDeck?.();
      if (!d) return;
      const urls = new Set();
      const cards = [...(d.commanders || []), ...(d.main || []).map((e) => e.card), ...(d.sideboard || []).map((e) => e.card)];
      for (let i = 0; i < cards.length && urls.size < 220; i++) {
        const c = cards[i];
        if (!c) continue;
        const a0 = b.getCardImage(c, 'art_crop', 0);
        const n0 = b.getCardImage(c, 'normal', 0);
        if (a0) urls.add(a0);
        if (n0) urls.add(n0);
        if (Array.isArray(c.card_faces) && c.card_faces.length > 1) {
          const n1 = b.getCardImage(c, 'normal', 1);
          if (n1) urls.add(n1);
        }
      }
      if (!urls.size) return;
      const cache = await caches.open('edh-lite-art-v1');
      for (const u of urls) {
        if (state.hibernated || document.visibilityState === 'hidden') break;
        const hit = await cache.match(u);
        if (!hit) {
          // Plain fetch lets sw.js intercept, store once in edh-lite-art-v1, and maintain trimCache count
          await fetch(u, { mode: 'cors', credentials: 'omit' }).catch(() => {});
        }
      }
    } catch (_) {}
  }

  function findCardByName(name) {
    if (!state.ready || !name) return null;
    const low = String(name).trim().replace(/\s+\/\/?\s+/g, ' // ').toLowerCase();
    return state.byName.get(low) || state.byName.get(low.split('//')[0].trim()) || null;
  }

  // Zero-RAM automatic typo healer for decklist imports (runs only on unmatched lines)
  function normFuzzyText(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[’‘`]/g, "'")
      .replace(/[“”"]/g, ' ')
      .replace(/\s+\/\/?\s+/g, ' // ')
      .replace(/[^a-z0-9' ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function damerauDistanceMax(a, b, maxDist) {
    const la = a.length;
    const lb = b.length;
    if (Math.abs(la - lb) > maxDist) return maxDist + 1;
    if (a === b) return 0;
    let prev2 = new Array(lb + 1);
    let prev = new Array(lb + 1);
    let curr = new Array(lb + 1);
    for (let j = 0; j <= lb; j++) prev[j] = j;
    for (let i = 1; i <= la; i++) {
      curr[0] = i;
      let rowMin = i;
      const ca = a.charCodeAt(i - 1);
      for (let j = 1; j <= lb; j++) {
        const cb = b.charCodeAt(j - 1);
        const cost = ca === cb ? 0 : 1;
        let v = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) {
          v = Math.min(v, prev2[j - 2] + 1);
        }
        curr[j] = v;
        if (v < rowMin) rowMin = v;
      }
      if (rowMin > maxDist) return maxDist + 1;
      const tmp = prev2;
      prev2 = prev;
      prev = curr;
      curr = tmp;
    }
    return prev[lb];
  }

  function findFuzzyCardByName(rawName) {
    if (!state.ready || !rawName) return null;
    const exact = findCardByName(rawName);
    if (exact) return exact;

    const qNorm = normFuzzyText(String(rawName).split('//')[0]);
    const qLen = qNorm.length;
    if (qLen < 4 || qLen > 70) return null;
    const maxDist = qLen <= 7 ? 1 : (qLen <= 16 ? 2 : 3);
    const qNoThe = qNorm.startsWith('the ') ? qNorm.slice(4) : qNorm;

    let bestCard = null;
    let bestDist = maxDist + 1;
    let bestSameFirst = false;
    let bestLenDiff = 99;
    let bestRank = Infinity;

    const legendShortHits = [];

    for (let i = 0; i < state.cards.length; i++) {
      const c = state.cards[i];
      if (!c) continue;
      const frontRaw = c._frontLower || c._nameLower || '';
      if (!frontRaw) continue;

      // Exact match if only "The " prefix was omitted/added (e.g. "Ozolith" -> "The Ozolith")
      if (frontRaw === 'the ' + qNoThe || (frontRaw.startsWith('the ') && frontRaw.slice(4) === qNorm)) {
        return c;
      }

      // Track unambiguous single-word Legendary short-name before comma (e.g. "Vorosh" -> "Vorosh, the Hunter")
      if (qLen >= 5 && !qNorm.includes(' ') && c._typeLower && c._typeLower.includes('legendary') && frontRaw.includes(',')) {
        const shortLead = normFuzzyText(frontRaw.split(',')[0]);
        if (shortLead === qNorm) legendShortHits.push(c);
      }

      if (Math.abs(frontRaw.length - qLen) > maxDist + 2) continue;
      const candNorm = normFuzzyText(frontRaw);
      const lenDiff = Math.abs(candNorm.length - qLen);
      if (lenDiff > maxDist) continue;

      const d = damerauDistanceMax(qNorm, candNorm, maxDist);
      if (d > maxDist) continue;

      const sameFirst = candNorm.charCodeAt(0) === qNorm.charCodeAt(0);
      const rank = typeof c.edhrec_rank === 'number' ? c.edhrec_rank : 999999;

      if (
        d < bestDist ||
        (d === bestDist && sameFirst && !bestSameFirst) ||
        (d === bestDist && sameFirst === bestSameFirst && lenDiff < bestLenDiff) ||
        (d === bestDist && sameFirst === bestSameFirst && lenDiff === bestLenDiff && rank < bestRank)
      ) {
        bestDist = d;
        bestCard = c;
        bestSameFirst = sameFirst;
        bestLenDiff = lenDiff;
        bestRank = rank;
      }
    }

    if (bestCard) return bestCard;
    if (legendShortHits.length === 1) return legendShortHits[0];
    return null;
  }

  function cmpNum(val, op, target) {
    if (val === null || val === undefined || Number.isNaN(val)) return false;
    if (op === '=' || op === ':') return val === target;
    if (op === '<=') return val <= target;
    if (op === '<') return val < target;
    if (op === '>=') return val >= target;
    if (op === '>') return val > target;
    if (op === '!=') return val !== target;
    return false;
  }

  // Local Scryfall-style syntax + plain text query compiler (supports o:, t:, c:, id:, mv, pow, tou, r:, s:, usd, is:, -negation, quotes, and OR)
  function tokenizeQuery(raw) {
    const tokens = [];
    const re = /(-?[a-zA-Z]+(?:!=|<=|>=|:|=|<|>)"[^"]*"|-?"[^"]+"|\(|\)|\bOR\b|\S+)/gi;
    let m;
    while ((m = re.exec(raw)) !== null) {
      tokens.push(m[0]);
    }
    return tokens;
  }

  function makeAtomMatcher(tok, helpers) {
    let neg = false;
    let s = tok;
    if (s.startsWith('-') && s.length > 1) {
      neg = true;
      s = s.slice(1);
    }

    const wrap = (fn) => (neg ? (c) => !fn(c) : fn);

    if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
      const ph = s.slice(1, -1).trim().toLowerCase();
      return wrap((c) => c._nameLower.includes(ph) || c._oracleLower.includes(ph));
    }

    if (s.startsWith('!')) {
      const exact = s.slice(1).replace(/^"|"$/g, '').trim().toLowerCase();
      return wrap((c) => c._nameLower === exact || c._frontLower === exact);
    }

    const opMatch = s.match(/^([a-zA-Z]+)(!=|<=|>=|:|=|<|>)(.+)$/);
    if (opMatch) {
      const key = opMatch[1].toLowerCase();
      const op = opMatch[2];
      const val = opMatch[3].replace(/^"|"$/g, '').trim().toLowerCase();

      if (key === 'o' || key === 'oracle' || key === 'fo') {
        return wrap((c) => {
          const needle = val.replace(/~/g, c._frontLower);
          return c._oracleLower.includes(needle) || c._oracleLower.includes(val);
        });
      }
      if (key === 't' || key === 'type') {
        return wrap((c) => c._typeLower.includes(val));
      }
      if (key === 'name' || key === 'n') {
        return wrap((c) => c._nameLower.includes(val));
      }
      if (key === 'kw' || key === 'keyword') {
        return wrap((c) => c._oracleLower.includes(val));
      }
      if (key === 's' || key === 'set' || key === 'e') {
        return wrap((c) => cardHasSet(c, val));
      }
      if (key === 'r' || key === 'rarity') {
        const rFull = RARITY_MAP[val] || val;
        if (op === ':' || op === '=') return wrap((c) => c.rarity === rFull);
        const order = ['common', 'uncommon', 'rare', 'mythic'];
        const tIdx = order.indexOf(rFull);
        return wrap((c) => cmpNum(order.indexOf(c.rarity), op, tIdx));
      }
      if (key === 'mv' || key === 'cmc') {
        const n = Number(val);
        return wrap((c) => cmpNum(c.cmc, op, n));
      }
      if (key === 'pow' || key === 'power') {
        const n = Number(val);
        return wrap((c) => cmpNum(c._powNum, op, n));
      }
      if (key === 'tou' || key === 'toughness') {
        const n = Number(val);
        return wrap((c) => cmpNum(c._touNum, op, n));
      }
      if (key === 'usd') {
        const n = Number(val);
        return wrap((c) => cmpNum(c._usdNum, op, n));
      }
      if (key === 'a' || key === 'artist') {
        return wrap((c) => (c.artist || '').toLowerCase().includes(val));
      }
      if (key === 'c' || key === 'color' || key === 'id' || key === 'identity' || key === 'produces') {
        const targetCols = val === 'c' || val === 'colorless' ? [] : val.toUpperCase().split('').filter((x) => 'WUBRGC'.includes(x));
        return wrap((c) => {
          const arr = (key === 'id' || key === 'identity') ? c.color_identity : (key === 'produces' ? c.produced_mana : c.colors);
          if (val === 'c' || val === 'colorless') {
            return key === 'produces' ? arr.includes('C') : arr.length === 0;
          }
          if (val === 'm' || val === 'multicolor') return arr.length > 1;
          if (!Number.isNaN(Number(val))) return cmpNum(arr.length, op, Number(val));
          const noC = targetCols.filter((x) => x !== 'C');
          if (op === '<=') return arr.every((x) => noC.includes(x) || (key === 'produces' && targetCols.includes(x)));
          if (op === '=') return noC.length === arr.length && noC.every((x) => arr.includes(x));
          if (op === '>=' || op === ':') return targetCols.every((x) => arr.includes(x));
          if (op === '<') return arr.length < noC.length && arr.every((x) => noC.includes(x));
          if (op === '>') return arr.length > noC.length && noC.every((x) => arr.includes(x));
          return false;
        });
      }
      if (key === 'is' || key === 'not') {
        const invert = key === 'not';
        const baseFn = (c) => {
          if (val === 'commander') return helpers.isCommanderEligible(c);
          if (val === 'gamechanger' || val === 'gc') return Boolean(helpers.getGameChangerInfo(c));
          if (val === 'dfc' || val === 'double-faced' || val === 'mdfc' || val === 'transform') return Array.isArray(c.card_faces) && c.card_faces.length > 1;
          if (val === 'permanent') return !/\b(instant|sorcery)\b/.test(c._typeLower);
          if (val === 'spell') return !c._typeLower.includes('land');
          if (val === 'historic') return /\b(legendary|artifact|saga)\b/.test(c._typeLower);
          return true;
        };
        return wrap((c) => (invert ? !baseFn(c) : baseFn(c)));
      }
    }

    const low = s.replace(/^"|"$/g, '').toLowerCase();
    return wrap((c) => c._nameLower.includes(low) || c._oracleLower.includes(low) || c._typeLower.includes(low));
  }

  function compileRawQuery(raw, helpers) {
    if (!raw) return null;
    const tokens = tokenizeQuery(raw);
    if (!tokens.length) return null;

    // Recursive descent parser for OR, implicit AND, and parentheses
    let pos = 0;
    function parseOr() {
      let left = parseAnd();
      while (pos < tokens.length && tokens[pos].toUpperCase() === 'OR') {
        pos++;
        const right = parseAnd();
        const prev = left;
        left = (c) => prev(c) || right(c);
      }
      return left;
    }
    function parseAnd() {
      let left = parsePrimary();
      while (pos < tokens.length && tokens[pos] !== ')' && tokens[pos].toUpperCase() !== 'OR') {
        const right = parsePrimary();
        const prev = left;
        left = (c) => prev(c) && right(c);
      }
      return left;
    }
    function parsePrimary() {
      if (pos >= tokens.length) return () => true;
      const t = tokens[pos];
      if (t === '(') {
        pos++;
        const inner = parseOr();
        if (pos < tokens.length && tokens[pos] === ')') pos++;
        return inner;
      }
      if (t === '-( ' || (t === '-' && tokens[pos + 1] === '(')) {
        pos += 2;
        const inner = parseOr();
        if (pos < tokens.length && tokens[pos] === ')') pos++;
        return (c) => !inner(c);
      }
      pos++;
      return makeAtomMatcher(t, helpers);
    }

    try {
      return parseOr();
    } catch (_) {
      const words = raw.toLowerCase().split(/\s+/).filter(Boolean);
      return (c) => words.every((w) => c._nameLower.includes(w) || c._oracleLower.includes(w));
    }
  }

  function searchLocally(ctx) {
    const {
      ui, els, activeDeck, getCommanderIdentitySet, isCardAllowedByRulebreaker,
      getEffectiveBracketPool, getGameChangerInfo, isMLDCard, isCommanderEligible, getCardRoles, loadMore
    } = ctx;

    if (loadMore && state.lastSorted.length) {
      const nextSlice = state.lastSorted.slice(state.pageOffset, state.pageOffset + PAGE_SIZE);
      state.pageOffset += nextSlice.length;
      return {
        data: nextSlice,
        has_more: state.pageOffset < state.lastSorted.length,
        total_cards: state.lastSorted.length
      };
    }

    const deck = activeDeck();
    const hasCmdrLock = deck.commanders.length > 0 && ui.cmdrIdLock && !ui.browseMode;
    const cmdrIdSet = hasCmdrLock ? getCommanderIdentitySet(deck) : null;

    const raw = els.searchInput.value.trim();
    const queryFn = raw ? compileRawQuery(raw, { isCommanderEligible, getGameChangerInfo }) : null;
    const subTokens = els.subtypeInput.value.trim().toLowerCase().split(/[,\s]+/).filter(Boolean);

    const matchStat = (cardVal, op, rawVal) => {
      if (rawVal === '7+') {
        if (cardVal === null || cardVal === undefined) return false;
        if (op === '=' || op === '>=' || op === '>') return cardVal >= 7;
        if (op === '<=') return true;
        if (op === '<') return cardVal < 7;
        return cardVal >= 7;
      }
      return cmpNum(cardVal, op, Number(rawVal));
    };

    const hasMv = els.mvVal.value !== '';
    const mvRaw = els.mvVal.value;
    const mvOp = els.mvOp.value;

    const hasPow = els.powVal.value !== '';
    const powRaw = els.powVal.value;
    const powOp = els.powOp.value;

    const hasTou = els.touVal.value !== '';
    const touRaw = els.touVal.value;
    const touOp = els.touOp.value;

    const hasUsd = els.usdVal.value !== '';
    const usdTarget = hasUsd ? Number(els.usdVal.value) : 0;
    const usdOp = els.usdOp.value;

    const selCols = [...ui.selectedColors];
    const skipWubrgColorFilter = hasCmdrLock && cmdrIdSet.size === 5;
    const selProds = [...ui.selectedProduces];
    const selTypes = [...ui.selectedTypes].map((t) => t.toLowerCase());
    const selRoles = ui.selectedRoles ? [...ui.selectedRoles] : [];
    const selSetsLower = [...ui.selectedSets].map((s) => s.toLowerCase());
    const bPool = getEffectiveBracketPool();
    const partnerExact = (ui.browseMode === 'partner_with' && ui.browsePartnerName) ? ui.browsePartnerName.trim().toLowerCase() : '';

    const matches = [];
    for (let idx = 0; idx < state.cards.length; idx++) {
      const card = state.cards[idx];

      if (ui.browseMode === 'commander') {
        if (!isCommanderEligible(card)) continue;
      } else if (ui.browseMode === 'partner') {
        if (!/\bpartner\b/.test(card._oracleLower) || /partner with|partner\s*[—–-]/.test(card._oracleLower)) continue;
      } else if (ui.browseMode === 'background') {
        if (!card._typeLower.includes('background')) continue;
      } else if (ui.browseMode === 'cmdr_for_bg') {
        if (!card._oracleLower.includes('choose a background')) continue;
      } else if (ui.browseMode === 'doctor') {
        const sub = (card._typeLower.split(/[—-]/)[1] || '').trim();
        if (sub !== 'time lord doctor') continue;
      } else if (ui.browseMode === 'companion') {
        if (!card._oracleLower.includes("doctor's companion")) continue;
      } else if (ui.browseMode === 'friends') {
        if (!card._oracleLower.includes('friends forever')) continue;
      } else if (ui.browseMode === 'partner_group' && ui.browsePartnerName) {
        if (!card._oracleLower.includes(ui.browsePartnerName.trim().toLowerCase())) continue;
      } else if (partnerExact) {
        if (card._nameLower !== partnerExact && card._frontLower !== partnerExact) continue;
      }

      if (hasCmdrLock && cmdrIdSet.size < 5) {
        let legalId = true;
        for (let k = 0; k < card.color_identity.length; k++) {
          if (!cmdrIdSet.has(card.color_identity[k])) { legalId = false; break; }
        }
        if (!legalId && !(isCardAllowedByRulebreaker && isCardAllowedByRulebreaker(card, deck))) continue;
      }

      if (queryFn && !queryFn(card)) continue;

      if (selCols.length > 0 && !skipWubrgColorFilter) {
        const cArr = ui.colorMode === 'id' ? card.color_identity : card.colors;
        const nonC = selCols.filter((c) => c !== 'C');
        const hasC = selCols.includes('C');
        if (ui.colorOp === 'and') {
          if (hasC && nonC.length) continue; // Cannot be simultaneously colorless AND colored
          if (hasC) {
            if (cArr.length !== 0) continue;
          } else if (ui.colorOnly) {
            // Exact multicolor match (e.g. WUBRG + AND + Only => strictly 5-color cards)
            if (cArr.length !== nonC.length || !nonC.every((c) => cArr.includes(c))) continue;
          } else {
            // Must include all selected colors (may include additional colors when Only is unchecked)
            if (!nonC.every((c) => cArr.includes(c))) continue;
          }
        } else {
          // OR mode
          if (ui.colorOnly) {
            // Subset of selected colors (at least one selected color unless C is also selected)
            if (nonC.length && hasC) {
              if (!cArr.every((c) => nonC.includes(c))) continue;
            } else if (nonC.length) {
              if (cArr.length === 0 || !cArr.every((c) => nonC.includes(c))) continue;
            } else {
              if (cArr.length !== 0) continue;
            }
          } else {
            const check = (col) => (col === 'C' ? cArr.length === 0 : cArr.includes(col));
            if (!selCols.some(check)) continue;
          }
        }
      }

      if (selProds.length > 0 || ui.producesAny) {
        const pm = card.produced_mana;
        const checks = selProds.map((c) => pm.includes(c));
        if (ui.producesAny) checks.push(['W', 'U', 'B', 'R', 'G'].every((c) => pm.includes(c)));
        if (ui.producesOp === 'and' ? !checks.every(Boolean) : !checks.some(Boolean)) continue;
        if (ui.producesOnly && !ui.producesAny && selProds.length > 0) {
          if (!pm.length || !pm.every((c) => selProds.includes(c))) continue;
        }
      }

      if (selTypes.length > 0) {
        const tMatch = (t) => card._typeLower.includes(t);
        if (ui.typeOp === 'or' ? !selTypes.some(tMatch) : !selTypes.every(tMatch)) continue;
      }
      if (subTokens.length > 0) {
        if (!subTokens.every((st) => card._typeLower.includes(st))) continue;
      }

      if (selSetsLower.length > 0) {
        let inSet = false;
        for (let k = 0; k < selSetsLower.length; k++) {
          if (cardHasSet(card, selSetsLower[k])) {
            inSet = true;
            break;
          }
        }
        if (!inSet) continue;
      }

      if (ui.selectedRarities.size > 0 && !ui.selectedRarities.has(card.rarity)) continue;

      if (selRoles.length > 0 && typeof getCardRoles === 'function') {
        const cRoles = getCardRoles(card, deck);
        const roleOk = ui.roleOp === 'and'
          ? selRoles.every((rid) => cRoles.includes(rid))
          : selRoles.some((rid) => cRoles.includes(rid));
        if (!roleOk) continue;
      }

      if (hasMv && !matchStat(card.cmc, mvOp, mvRaw)) continue;
      if (hasPow && !matchStat(card._powNum, powOp, powRaw)) continue;
      if (hasTou && !matchStat(card._touNum, touOp, touRaw)) continue;
      if (hasUsd && !cmpNum(getSearchCardPrice(card), usdOp, usdTarget)) continue;

      const gcInfo = getGameChangerInfo(card);
      if (ui.gcFilterMode === 'only' && !gcInfo) continue;
      if (ui.gcFilterMode === 'fast' && !(gcInfo && gcInfo.fastMana)) continue;
      if (ui.gcFilterMode === 'exclude' && gcInfo) continue;

      if (bPool === 2) {
        if (ui.gcFilterMode !== 'only' && ui.gcFilterMode !== 'fast' && gcInfo) continue;
        if (isMLDCard(card)) continue;
      } else if (bPool === 3) {
        if (ui.gcFilterMode !== 'fast' && gcInfo && gcInfo.fastMana) continue;
        if (isMLDCard(card)) continue;
      } else if (bPool === 4) {
        if (isMLDCard(card)) continue;
      }

      matches.push(card);
    }

    const sortKey = els.sortSelect.value;
    const dirMul = ui.sortDir === 'desc' ? -1 : 1;
    matches.sort((a, b) => {
      let va, vb;
      if (sortKey === 'cmc') {
        va = typeof a.cmc === 'number' && !Number.isNaN(a.cmc) ? a.cmc : (Number(a.cmc) || 0);
        vb = typeof b.cmc === 'number' && !Number.isNaN(b.cmc) ? b.cmc : (Number(b.cmc) || 0);
      }
      else if (sortKey === 'edhrec') { va = a.edhrec_rank; vb = b.edhrec_rank; }
      else if (sortKey === 'usd') { va = getSearchCardPrice(a); vb = getSearchCardPrice(b); }
      else if (sortKey === 'power') { va = a._powNum; vb = b._powNum; }
      else if (sortKey === 'toughness') { va = a._touNum; vb = b._touNum; }
      else if (sortKey === 'released') {
        if (!a.released_at && !b.released_at) return a.name.localeCompare(b.name);
        if (!a.released_at) return 1;
        if (!b.released_at) return -1;
        const c = a.released_at.localeCompare(b.released_at) * dirMul;
        return c !== 0 ? c : a.name.localeCompare(b.name);
      } else {
        return a.name.localeCompare(b.name) * dirMul;
      }

      const aNull = va === null || va === undefined;
      const bNull = vb === null || vb === undefined;
      if (aNull && bNull) return a.name.localeCompare(b.name);
      if (aNull) return 1;
      if (bNull) return -1;
      if (va !== vb) return (va - vb) * dirMul;
      return a.name.localeCompare(b.name);
    });

    state.lastSorted = matches;
    const firstPage = matches.slice(0, PAGE_SIZE);
    state.pageOffset = firstPage.length;
    return {
      data: firstPage,
      has_more: state.pageOffset < matches.length,
      total_cards: matches.length
    };
  }

  // Phase 6: Offline Combo Indexer & Instant Deck Combo Analyzer
  function normComboCardKey(name) {
    return String(name || '').replace(/\s+\/\/?\s+/g, ' // ').split('//')[0].trim().toLowerCase();
  }

  function getActivePriceProvider() {
    const p = state.bridge?.appState?.prefs?.priceProvider;
    return (p === 'manapool' || p === 'cardkingdom' || p === 'cardmarket') ? p : 'tcgplayer';
  }

  function lookupVendorPrice(cardName, opts = {}) {
    const key = normComboCardKey(cardName);
    if (!key) return null;
    const provider = opts.provider || getActivePriceProvider();
    const isFoil = Boolean(opts.foil);
    const setCode = opts.set ? String(opts.set).trim().toLowerCase() : '';
    const cn = opts.cn ? String(opts.cn).trim().toLowerCase() : '';
    const pk = (setCode && cn) ? `${setCode}:${cn}` : '';

    // 1. Live printing-specific override prices passed in directly from deck.printOverrides
    if (opts.printPrices && typeof opts.printPrices === 'object') {
      const pp = opts.printPrices;
      if (provider === 'tcgplayer') {
        const v = isFoil ? (pp.uf ?? pp.u) : (pp.u ?? pp.uf);
        if (v != null && Number(v) > 0) return Number(v);
      } else if (provider === 'cardmarket') {
        const v = isFoil ? (pp.ef ?? pp.e) : (pp.e ?? pp.ef);
        if (v != null && Number(v) > 0) return Number(v);
      }
    }

    // 2. Printing-level vendor overlay ("set:cn" -> [mpReg, mpFoil, ckReg, ckFoil])
    const vp = state.vendorPrices;
    if (pk && vp?.prints && Object.prototype.hasOwnProperty.call(vp.prints, pk)) {
      const pArr = vp.prints[pk];
      if (Array.isArray(pArr)) {
        if (provider === 'manapool') {
          const v = isFoil ? (pArr[1] ?? pArr[0]) : (pArr[0] ?? pArr[1]);
          if (v != null && Number(v) > 0) return Number(v);
        } else if (provider === 'cardkingdom') {
          const v = isFoil ? (pArr[3] ?? pArr[2]) : (pArr[2] ?? pArr[3]);
          if (v != null && Number(v) > 0) return Number(v);
        }
      }
    }

    // 3. Card-level vendor overlay (cards[key] -> [tcgFoil, eurReg, eurFoil, mpReg, mpFoil, ckReg, ckFoil])
    if (vp?.cards && Object.prototype.hasOwnProperty.call(vp.cards, key)) {
      const cArr = vp.cards[key];
      if (Array.isArray(cArr)) {
        if (provider === 'tcgplayer' && isFoil && cArr[0] != null) return Number(cArr[0]);
        if (provider === 'cardmarket') {
          const v = isFoil ? (cArr[2] ?? cArr[1]) : (cArr[1] ?? cArr[2]);
          if (v != null && Number(v) > 0) return Number(v);
        } else if (provider === 'manapool') {
          const v = isFoil ? (cArr[4] ?? cArr[3]) : (cArr[3] ?? cArr[4]);
          if (v != null && Number(v) > 0) return Number(v);
        } else if (provider === 'cardkingdom') {
          const v = isFoil ? (cArr[6] ?? cArr[5]) : (cArr[5] ?? cArr[6]);
          if (v != null && Number(v) > 0) return Number(v);
        }
      }
    }

    // 4. Live Scryfall /cards/collection or print-picker fallback (instant EUR & TCG Foil before card-data rebuilds)
    const live = state.liveScryfallPrices.get(key);
    if (live) {
      if (provider === 'tcgplayer') {
        const v = isFoil ? (live.usdFoil ?? live.usd) : (live.usd ?? live.usdFoil);
        if (v != null && Number(v) > 0) return Number(v);
      } else if (provider === 'cardmarket') {
        const v = isFoil ? (live.eurFoil ?? live.eur) : (live.eur ?? live.eurFoil);
        if (v != null && Number(v) > 0) return Number(v);
      }
    }

    // 5. Base TCGplayer USD fallback on hydrated card
    if (provider === 'tcgplayer') {
      const baseCard = findCardByName(cardName);
      if (baseCard && baseCard._usdNum != null && !Number.isNaN(baseCard._usdNum)) return baseCard._usdNum;
    }
    return null;
  }

  function getSearchCardPrice(card) {
    if (!card) return null;
    const provider = getActivePriceProvider();
    if (provider === 'tcgplayer') return card._usdNum;
    return lookupVendorPrice(card.name, { provider, foil: false });
  }

  let vendorPricesLastMissAt = 0;

  async function ensureVendorPrices(forceNetwork = false) {
    if (state.vendorPrices && !forceNetwork && Object.keys(state.vendorPrices.cards || {}).length > 0) {
      return true;
    }
    if (state.vendorPricesPromise) return state.vendorPricesPromise;
    if (!forceNetwork && vendorPricesLastMissAt > 0 && (Date.now() - vendorPricesLastMissAt) < 10 * 60 * 1000) {
      return false;
    }

    state.vendorPricesSyncing = true;
    state.vendorPricesPromise = (async () => {
      try {
        if (!forceNetwork) {
          const { data: parsed, format } = await idbReadJson('prices_json_v1');
          if (parsed && parsed.cards && Object.keys(parsed.cards).length > 0) {
            state.vendorPrices = parsed;
            vendorPricesLastMissAt = 0;
            if (format !== 'utf8') {
              setTimeout(() => idbWriteJsonUtf8('prices_json_v1', parsed).catch(() => {}), 3000);
            }
            state.bridge?.refreshAllViews?.();
            return true;
          }
        }
        if (!navigator.onLine) return Boolean(state.vendorPrices);

        const ver = state.meta?.pricesUpdatedAt || state.meta?.updatedAt || Date.now();
        for (const url of resolveCandidateUrls('prices-slim.json')) {
          try {
            const res = await fetch(`${url}?v=${encodeURIComponent(String(ver))}`, { cache: 'no-store' });
            if (!res.ok) continue;
            const payload = await res.json();
            if (payload && typeof payload === 'object' && payload.cards) {
              state.vendorPrices = payload;
              const hasCards = Object.keys(payload.cards).length > 0;
              if (hasCards) {
                vendorPricesLastMissAt = 0;
                idbWriteJsonUtf8('prices_json_v1', payload).catch(() => {});
              } else {
                vendorPricesLastMissAt = Date.now();
              }
              state.bridge?.refreshAllViews?.();
              return hasCards;
            }
          } catch (_) {}
        }
        vendorPricesLastMissAt = Date.now();
        return false;
      } catch (_) {
        return false;
      } finally {
        state.vendorPricesSyncing = false;
        state.vendorPricesPromise = null;
        state.bridge?.refreshAllViews?.();
      }
    })();

    return state.vendorPricesPromise;
  }

  // Fast live Scryfall /cards/collection price hydration for active deck (up to 75 cards/request)
  // Ensures Cardmarket EUR & TCGplayer Foil prices work immediately even before GitHub Action generates prices-slim.json!
  let liveDeckHydratingId = '';
  async function hydrateDeckScryfallPrices(deck) {
    if (!deck || !navigator.onLine) return false;
    const provider = getActivePriceProvider();
    if (provider !== 'cardmarket' && provider !== 'tcgplayer') return false;
    if (state.vendorPrices && Object.keys(state.vendorPrices.cards || {}).length > 100) return true;

    const names = [];
    const seen = new Set();
    const consider = (nm) => {
      const k = normComboCardKey(nm);
      if (!k || seen.has(k) || state.liveScryfallPrices.has(k)) return;
      seen.add(k);
      names.push(String(nm).split('//')[0].trim());
    };
    (deck.commanders || []).forEach((c) => consider(typeof c === 'string' ? c : c?.name));
    (deck.main || []).forEach((e) => consider(e?.name));
    (deck.sideboard || []).forEach((e) => consider(e?.name));

    if (!names.length || liveDeckHydratingId === deck.id) return false;
    liveDeckHydratingId = deck.id;
    try {
      for (let i = 0; i < names.length; i += 75) {
        const batch = names.slice(i, i + 75).map((name) => ({ name }));
        const res = await scryfallFetch('https://api.scryfall.com/cards/collection', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifiers: batch })
        });
        if (!res.ok) break;
        const data = await res.json();
        (data.data || []).forEach((c) => {
          const k = normComboCardKey(c.name);
          if (!k) return;
          const numOrNull = (v) => (v != null && !Number.isNaN(Number(v)) && Number(v) > 0 ? Number(v) : null);
          state.liveScryfallPrices.set(k, {
            usd: numOrNull(c.prices?.usd),
            usdFoil: numOrNull(c.prices?.usd_foil ?? c.prices?.usd_etched),
            eur: numOrNull(c.prices?.eur),
            eurFoil: numOrNull(c.prices?.eur_foil ?? c.prices?.eur_etched)
          });
        });
      }
      state.bridge?.refreshAllViews?.();
      return true;
    } catch (_) {
      return false;
    } finally {
      liveDeckHydratingId = '';
    }
  }

  // Hydrate missing art/prices/metadata on compact imported printOverrides ({ s, cn, foil })
  // using Scryfall's batched POST /cards/collection endpoint (up to 75 cards/request).
  let printHydratingId = '';
  async function hydrateMissingPrintOverrides(deck) {
    if (!deck || !navigator.onLine || !deck.printOverrides) return false;
    if (printHydratingId === deck.id) return false;
    const pending = [];
    Object.entries(deck.printOverrides).forEach(([key, entry]) => {
      if (!entry || typeof entry !== 'object') return;
      const s = String(entry.s || '').trim().toLowerCase();
      const cn = String(entry.cn || '').trim();
      if (!s || !cn) return;
      if (entry.id && entry.ia && entry.ig) return;
      pending.push({ key, s, cn });
    });
    if (!pending.length) return false;
    printHydratingId = deck.id;
    let updated = 0;
    try {
      for (let i = 0; i < pending.length; i += 75) {
        const chunk = pending.slice(i, i + 75);
        const res = await scryfallFetch('https://api.scryfall.com/cards/collection', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            identifiers: chunk.map((item) => ({ set: item.s, collector_number: item.cn }))
          })
        });
        if (!res.ok) break;
        const data = await res.json();
        const bySetCn = new Map();
        (data.data || []).forEach((raw) => {
          const norm = normalizeScryfallPrinting(raw);
          if (norm && norm.set && norm.cn) {
            bySetCn.set(`${norm.set}:${norm.cn.toLowerCase()}`, norm);
          }
        });
        chunk.forEach(({ key, s, cn }) => {
          const norm = bySetCn.get(`${s}:${cn.toLowerCase()}`);
          if (!norm) return;
          const existing = deck.printOverrides?.[key];
          if (!existing) return;
          const baseCard = findCardByName(key);
          if (!existing.foil && baseCard && baseCard.id && norm.id === baseCard.id) {
            delete deck.printOverrides[key];
            updated++;
            return;
          }
          const merged = {
            foil: Boolean(existing.foil),
            id: norm.id,
            s: norm.set,
            sn: norm.set_name,
            cn: norm.cn,
            ar: norm.artist,
            u: norm.usd,
            uf: norm.usdFoil,
            e: norm.eur,
            ef: norm.eurFoil,
            ia: norm.art,
            ig: norm.normal,
            f: Array.isArray(norm.faces) ? norm.faces.map((f) => ({ ia: f.art, ig: f.normal })) : undefined
          };
          deck.printOverrides[key] = merged;
          updated++;
        });
      }
      if (updated > 0) {
        state.bridge?.saveState?.(deck);
        state.bridge?.refreshAllViews?.();
      }
      return updated > 0;
    } catch (_) {
      return false;
    } finally {
      printHydratingId = '';
    }
  }

  function normalizeScryfallPrinting(c) {
    if (!c || typeof c !== 'object') return null;
    const pickImg = (u, k1, k2, k3) => {
      const raw = u?.[k1] || u?.[k2] || u?.[k3] || '';
      return /^https:\/\/(cards|api)\.scryfall\.(io|com)\//i.test(raw) ? raw : '';
    };
    const faces = Array.isArray(c.card_faces) && c.card_faces.length > 1
      ? c.card_faces.map((f) => ({
          art: pickImg(f.image_uris, 'art_crop', 'art', 'small'),
          normal: pickImg(f.image_uris, 'normal', 'grid', 'large'),
          artist: String(f.artist || '').slice(0, 100)
        }))
      : null;
    const art = pickImg(c.image_uris, 'art_crop', 'art', 'small') || (faces && faces[0]?.art) || '';
    const normal = pickImg(c.image_uris, 'normal', 'grid', 'large') || (faces && faces[0]?.normal) || '';
    const numOrNull = (v) => (v != null && !Number.isNaN(Number(v)) && Number(v) > 0 ? Number(v) : null);
    const finishes = Array.isArray(c.finishes) ? c.finishes : ['nonfoil'];
    return {
      id: String(c.id || '').slice(0, 64),
      set: String(c.set || '').toLowerCase().slice(0, 12),
      set_name: String(c.set_name || '').slice(0, 120),
      cn: String(c.collector_number || '').slice(0, 20),
      rarity: String(c.rarity || 'common').slice(0, 16),
      released_at: String(c.released_at || '').slice(0, 16),
      artist: String(c.artist || (faces && faces[0]?.artist) || '').slice(0, 100),
      frame_effects: Array.isArray(c.frame_effects) ? c.frame_effects.slice(0, 6).map((x) => String(x)) : [],
      border_color: String(c.border_color || '').slice(0, 20),
      full_art: Boolean(c.full_art),
      hasNonfoil: finishes.includes('nonfoil'),
      hasFoil: finishes.includes('foil') || finishes.includes('etched'),
      usd: numOrNull(c.prices?.usd),
      usdFoil: numOrNull(c.prices?.usd_foil ?? c.prices?.usd_etched),
      eur: numOrNull(c.prices?.eur),
      eurFoil: numOrNull(c.prices?.eur_foil ?? c.prices?.eur_etched),
      scryfall_uri: /^https:\/\/scryfall\.com\//i.test(String(c.scryfall_uri || '')) ? String(c.scryfall_uri) : '',
      art,
      normal,
      faces
    };
  }

  async function fetchCardPrintings(cardName) {
    const key = normComboCardKey(cardName);
    if (!key) return [];
    if (state.printingsCache.has(key)) {
      const hit = state.printingsCache.get(key);
      // Refresh LRU order
      state.printingsCache.delete(key);
      state.printingsCache.set(key, hit);
      return hit;
    }
    if (!navigator.onLine) return [];
    const exactName = String(cardName || '').trim();
    const frontOnly = exactName.split('//')[0].trim();
    const frontKey = normComboCardKey(frontOnly);
    const q = encodeURIComponent(`!"${exactName}" game:paper -set_type:memorabilia -set_type:token -set_type:minigame`);
    let url = `https://api.scryfall.com/cards/search?q=${q}&unique=prints&order=released&dir=desc`;
    const out = [];
    const fallbackOut = [];
    let pages = 0;
    let usedFrontFallback = false;
    while (url && pages < 3) {
      pages++;
      let res = await scryfallFetch(url);
      if (res.status === 404 && pages === 1 && frontOnly && frontOnly !== exactName) {
        usedFrontFallback = true;
        const q2 = encodeURIComponent(`!"${frontOnly}" game:paper -set_type:memorabilia -set_type:token -set_type:minigame`);
        res = await scryfallFetch(`https://api.scryfall.com/cards/search?q=${q2}&unique=prints&order=released&dir=desc`);
      }
      if (!res.ok) break;
      const data = await res.json();
      (data.data || []).forEach((raw) => {
        if (raw.digital) return;
        const rawName = String(raw.name || '');
        const rawKey = normComboCardKey(rawName);
        const norm = normalizeScryfallPrinting(raw);
        if (!norm) return;
        if (rawKey === key) {
          out.push(norm);
        } else if (usedFrontFallback && frontKey && normComboCardKey(rawName.split('//')[0]) === frontKey) {
          fallbackOut.push(norm);
        }
      });
      url = data.has_more ? data.next_page : null;
    }
    const finalOut = out.length ? out : fallbackOut;
    if (finalOut.length) {
      // Seed liveScryfallPrices with lowest paper EUR & USD foil seen across real printings
      let minUsd = null, minUsdFoil = null, minEur = null, minEurFoil = null;
      const takeMin = (cur, val) => (val != null ? (cur == null || val < cur ? val : cur) : cur);
      finalOut.forEach((p) => {
        minUsd = takeMin(minUsd, p.usd);
        minUsdFoil = takeMin(minUsdFoil, p.usdFoil);
        minEur = takeMin(minEur, p.eur);
        minEurFoil = takeMin(minEurFoil, p.eurFoil);
      });
      state.liveScryfallPrices.set(key, { usd: minUsd, usdFoil: minUsdFoil, eur: minEur, eurFoil: minEurFoil });

      while (state.printingsCache.size >= 40) {
        const oldest = state.printingsCache.keys().next().value;
        state.printingsCache.delete(oldest);
      }
      state.printingsCache.set(key, finalOut);
    }
    return finalOut;
  }

  // Tuple packing for local IndexedDB & in-memory combo table:
  // [id, u, p, b4 (0|1), pop, tc (0 if === u.length), m, rq, pr, d] with trailing falsy slots trimmed
  function packComboTuple(c) {
    if (Array.isArray(c)) return c;
    const u = Array.isArray(c.u) ? c.u : [];
    const p = Array.isArray(c.p) ? c.p : [];
    const arr = [
      String(c.id || ''),
      u,
      p,
      c.b4 === 1 ? 1 : 0,
      Number(c.pop) || 0,
      (c.tc && c.tc !== u.length) ? Number(c.tc) : 0,
      c.m || '',
      c.rq || '',
      c.pr || '',
      c.d || ''
    ];
    while (arr.length > 3 && !arr[arr.length - 1]) arr.pop();
    return arr;
  }

  function slimCombosForLocalIDB(payload) {
    if (!payload || !Array.isArray(payload.combos)) return payload;
    const slimCombos = [];
    for (let i = 0; i < payload.combos.length; i++) {
      const c = payload.combos[i];
      const id = Array.isArray(c) ? c[0] : c?.id;
      if (typeof id === 'string' && id.startsWith('bi-')) continue;
      slimCombos.push(packComboTuple(c));
    }
    return {
      meta: payload.meta,
      cards: payload.cards || [],
      features: payload.features || [],
      combos: slimCombos
    };
  }

  function indexComboPayload(payload) {
    const hasRemote = Boolean(payload && Array.isArray(payload.combos) && payload.combos.length > 0);
    const cards = hasRemote && Array.isArray(payload.cards) ? [...payload.cards] : [];
    const features = hasRemote && Array.isArray(payload.features) ? [...payload.features] : [];
    const combos = hasRemote ? payload.combos.map(packComboTuple) : [];

    const cardMap = new Map();
    cards.forEach((n, idx) => cardMap.set(normComboCardKey(n), idx));
    const featMap = new Map();
    features.forEach((f, idx) => featMap.set(String(f).toLowerCase(), idx));

    const getC = (n) => {
      const k = normComboCardKey(n);
      if (!cardMap.has(k)) { cardMap.set(k, cards.length); cards.push(n); }
      return cardMap.get(k);
    };
    const getF = (f) => {
      const k = String(f).toLowerCase();
      if (!featMap.has(k)) { featMap.set(k, features.length); features.push(f); }
      return featMap.get(k);
    };

    const sigToIndex = new Map();
    combos.forEach((c, idx) => {
      const uArr = c[1] || [];
      const s = [...uArr].sort((a, b) => a - b).join(',');
      if (!sigToIndex.has(s)) sigToIndex.set(s, idx);
    });

    // Ensure staple BUILTIN_COMBOS are always present (and enforce strict Dec 2026 2-card B4 floor on staples like Isochron + Dramatic Reversal)
    BUILTIN_COMBOS.forEach((bc) => {
      const uIds = bc.cards.map(getC).sort((a, b) => a - b);
      const sig = uIds.join(',');
      if (!sigToIndex.has(sig)) {
        sigToIndex.set(sig, combos.length);
        combos.push(packComboTuple({
          id: bc.id,
          u: uIds,
          p: bc.results.map(getF),
          tc: bc.tc,
          b4: bc.b4,
          m: bc.mana,
          rq: bc.req,
          pr: bc.prereq,
          d: bc.steps,
          pop: 9999
        }));
      } else if (bc.b4 === 1) {
        const ex = combos[sigToIndex.get(sig)];
        while (ex.length < 6) ex.push(0);
        ex[3] = 1;
        ex[5] = uIds.length === 2 ? 0 : 2;
      }
    });

    payload = {
      meta: {
        count: combos.length,
        updatedAt: payload?.meta?.updatedAt || new Date().toISOString().slice(0, 10),
        source: hasRemote && payload?.meta?.source !== 'builtin' && payload?.meta?.source !== 'empty'
          ? (payload?.meta?.source || 'commander-spellbook')
          : 'builtin'
      },
      cards,
      features,
      combos
    };

    state.comboData = payload;
    state.combosByCardIdx.clear();
    state.comboCardIdxByLower.clear();

    const indexedCards = payload.cards || [];
    for (let i = 0; i < indexedCards.length; i++) {
      const low = String(indexedCards[i] || '').trim().toLowerCase();
      state.comboCardIdxByLower.set(low, i);
      state.comboCardIdxByLower.set(normComboCardKey(low), i);
    }

    const indexedCombos = payload.combos || [];
    for (let cIdx = 0; cIdx < indexedCombos.length; cIdx++) {
      const u = indexedCombos[cIdx][1] || [];
      for (let j = 0; j < u.length; j++) {
        const cardId = u[j];
        let bucket = state.combosByCardIdx.get(cardId);
        if (!bucket) {
          bucket = [];
          state.combosByCardIdx.set(cardId, bucket);
        }
        bucket.push(cIdx);
      }
    }

    state.combosReady = payload.meta?.source !== 'builtin' && combos.length > 0;
  }

  function hydrateComboEntry(entry, missingCardName = null) {
    const cd = state.comboData;
    const isTup = Array.isArray(entry);
    const uArr = isTup ? (entry[1] || []) : (entry.u || []);
    const pArr = isTup ? (entry[2] || []) : (entry.p || []);
    const b4Val = isTup ? entry[3] : entry.b4;
    const popVal = isTup ? (entry[4] || 0) : (entry.pop || 0);
    const tcVal = isTup ? entry[5] : entry.tc;
    const mVal = isTup ? (entry[6] || '') : (entry.m || '');
    const rqVal = isTup ? (entry[7] || '') : (entry.rq || '');
    const prVal = isTup ? (entry[8] || '') : (entry.pr || '');
    const dVal = isTup ? (entry[9] || '') : (entry.d || '');

    const cardNames = uArr.map((id) => cd.cards[id] || 'Unknown Card');
    const results = pArr.map((id) => cd.features[id]).filter(Boolean);
    const totalPieces = tcVal || cardNames.length;
    const isTwoCardB4 = Boolean(totalPieces === 2 && Number(b4Val) === 1);
    const idStr = String(isTup ? entry[0] : entry.id);
    const spellbookUrl = idStr && !idStr.startsWith('bi-')
      ? `https://commanderspellbook.com/combo/${encodeURIComponent(idStr)}/`
      : '';
    const cachedSteps = (!dVal && !idStr.startsWith('bi-')) ? getCachedComboStepsMap()[idStr] : null;
    return {
      id: idStr,
      cards: cardNames,
      results,
      totalPieces,
      isTwoCardB4,
      manaNeeded: mVal,
      requires: rqVal,
      prerequisites: prVal || cachedSteps?.prerequisites || '',
      steps: dVal || cachedSteps?.steps || '',
      popularity: popVal,
      missingCard: missingCardName,
      spellbookUrl
    };
  }

  function analyzeDeckCombos(deck, options = {}) {
    if (!state.comboData) indexComboPayload(null);
    const cd = state.comboData;
    if (!cd || !deck) {
      return { assembled: [], twoCardB4: [], activeTwoCardB4: [], nearMisses: [], source: 'none', totalIndexed: 0 };
    }

    const cmdrSet = new Set((deck.commanders || []).map((c) => normComboCardKey(c.name)));
    const mainNames = [
      ...(deck.commanders || []).map((c) => c.name),
      ...(deck.main || []).map((e) => e.name)
    ];

    // On-demand lazy wake: if full 134k combo DB was deferred while deck was empty, wake automatically once >= 2 cards exist
    if (mainNames.length >= 2 && !state.combosReady && !state.combosSyncing && !state.hibernated && !state.combosWakePromise && !state.bridge?.shouldDeferCombos?.()) {
      hydrateCombosFromIDB().then((ok) => {
        if (!ok && !state.combosReady && !state.hibernated && navigator.onLine) {
          syncCombosDatabase(false);
        }
      }).catch(() => {});
    }
    const sbSet = new Set((deck.sideboard || []).map((e) => normComboCardKey(e.name)));

    const presentIdxSet = new Set();
    for (let i = 0; i < mainNames.length; i++) {
      const low = String(mainNames[i] || '').trim().toLowerCase();
      const idx = state.comboCardIdxByLower.get(low) ?? state.comboCardIdxByLower.get(normComboCardKey(low));
      if (idx !== undefined) presentIdxSet.add(idx);
    }

    // Count how many pieces of each candidate combo are present in Command Zone + Main Deck
    const hitCounts = new Map();
    presentIdxSet.forEach((cardIdx) => {
      const cList = state.combosByCardIdx.get(cardIdx);
      if (!cList) return;
      for (let i = 0; i < cList.length; i++) {
        const cPos = cList[i];
        hitCounts.set(cPos, (hitCounts.get(cPos) || 0) + 1);
      }
    });

    // Commander color identity guardrail for 1-card-away suggestions
    const hasCmdr = Array.isArray(deck.commanders) && deck.commanders.length > 0;
    const allowedColors = new Set();
    if (hasCmdr) {
      deck.commanders.forEach((c) => (c.color_identity || []).forEach((col) => allowedColors.add(col)));
    }

    const includeNear = options.includeNear !== false;
    const maxNear = options.maxNear || 40;
    const ignoredSet = new Set(Array.isArray(deck.ignoredCombos) ? deck.ignoredCombos.map(String) : []);

    const assembled = [];
    const nearRaw = [];

    hitCounts.forEach((haveCount, cPos) => {
      const entry = cd.combos[cPos];
      const u = Array.isArray(entry) ? (entry[1] || []) : (entry.u || []);
      const needCount = u.length;

      if (haveCount === needCount) {
        const hydrated = hydrateComboEntry(entry, null);
        hydrated.ignored = ignoredSet.has(hydrated.id);
        hydrated.usesCommander = hydrated.cards.some((n) => cmdrSet.has(normComboCardKey(n)));
        assembled.push(hydrated);
      } else if (includeNear && haveCount === needCount - 1 && needCount >= 2 && needCount <= 3) {
        // Find the single missing card
        let missingId = -1;
        for (let k = 0; k < u.length; k++) {
          if (!presentIdxSet.has(u[k])) { missingId = u[k]; break; }
        }
        if (missingId < 0) return;
        const missingName = cd.cards[missingId];
        if (!missingName) return;

        // Enforce Commander color identity on the missing card (respecting Rulebreaker exceptions)
        if (hasCmdr && allowedColors.size < 5) {
          const cardObj = findCardByName(missingName);
          const rbAllowed = cardObj && state.bridge?.isCardAllowedByRulebreaker?.(cardObj, deck);
          if (!rbAllowed) {
            const ci = !Array.isArray(entry) ? entry.ci : '';
            if (ci) {
              for (let k = 0; k < ci.length; k++) {
                if (!allowedColors.has(ci[k])) return;
              }
            }
            if (cardObj && Array.isArray(cardObj.color_identity)) {
              for (let k = 0; k < cardObj.color_identity.length; k++) {
                if (!allowedColors.has(cardObj.color_identity[k])) return;
              }
            }
          }
        }

        const hydrated = hydrateComboEntry(entry, missingName);
        hydrated.usesCommander = hydrated.cards.some((n) => cmdrSet.has(normComboCardKey(n)));
        hydrated.inSideboard = sbSet.has(normComboCardKey(missingName));
        nearRaw.push(hydrated);
      }
    });

    // Sort assembled: 2-card B4 combos first, then commander combos, then popularity
    assembled.sort((a, b) => {
      if (a.isTwoCardB4 !== b.isTwoCardB4) return a.isTwoCardB4 ? -1 : 1;
      if (a.totalPieces !== b.totalPieces) return a.totalPieces - b.totalPieces;
      if (a.usesCommander !== b.usesCommander) return a.usesCommander ? -1 : 1;
      return (b.popularity || 0) - (a.popularity || 0);
    });

    // Sort & cap near misses (Sideboard hits first, then Commander synergies, then 2-card, then popularity), deduplicating overly repetitive missing cards
    nearRaw.sort((a, b) => {
      if (a.inSideboard !== b.inSideboard) return a.inSideboard ? -1 : 1;
      if (a.usesCommander !== b.usesCommander) return a.usesCommander ? -1 : 1;
      if (a.totalPieces !== b.totalPieces) return a.totalPieces - b.totalPieces;
      return (b.popularity || 0) - (a.popularity || 0);
    });

    const nearMisses = [];
    const perMissingCount = new Map();
    for (let i = 0; i < nearRaw.length && nearMisses.length < maxNear; i++) {
      const item = nearRaw[i];
      const mKey = normComboCardKey(item.missingCard);
      const seen = perMissingCount.get(mKey) || 0;
      if (seen >= 3) continue;
      perMissingCount.set(mKey, seen + 1);
      nearMisses.push(item);
    }

    const twoCardB4 = assembled.filter((c) => c.isTwoCardB4);
    const activeTwoCardB4 = twoCardB4.filter((c) => !c.ignored);

    if (!state.combosReady && navigator.onLine) {
      scheduleLiveSpellbookCheck(deck);
    }

    return {
      assembled,
      twoCardB4,
      activeTwoCardB4,
      nearMisses,
      source: cd.meta?.source || 'commander-spellbook',
      totalIndexed: cd.combos?.length || 0
    };
  }

  function extractBrowserVariants(rawPayload) {
    if (!rawPayload) return [];
    if (Array.isArray(rawPayload)) return rawPayload;
    if (typeof rawPayload === 'object') {
      for (const k of ['variants', 'results', 'combos', 'data']) {
        if (Array.isArray(rawPayload[k])) return rawPayload[k];
        if (rawPayload[k] && typeof rawPayload[k] === 'object') {
          for (const sub of ['variants', 'results', 'combos']) {
            if (Array.isArray(rawPayload[k][sub])) return rawPayload[k][sub];
          }
        }
      }
      if (rawPayload.included && Array.isArray(rawPayload.included.variants)) return rawPayload.included.variants;
      let best = [];
      for (const val of Object.values(rawPayload)) {
        if (Array.isArray(val) && val.length > best.length) best = val;
      }
      if (best.length) return best;
    }
    return [];
  }

  function compactRawSpellbookInBrowser(rawPayload) {
    const list = extractBrowserVariants(rawPayload);
    if (!Array.isArray(list) || !list.length) return null;

    const cardTable = [];
    const cardIdxByName = new Map();
    const featTable = [];
    const featIdxByName = new Map();
    const getC = (n) => {
      let idx = cardIdxByName.get(n);
      if (idx === undefined) { idx = cardTable.length; cardTable.push(n); cardIdxByName.set(n, idx); }
      return idx;
    };
    const getF = (f) => {
      const clean = String(f || '').trim();
      if (!clean) return -1;
      let idx = featIdxByName.get(clean);
      if (idx === undefined) { idx = featTable.length; featTable.push(clean); featIdxByName.set(clean, idx); }
      return idx;
    };

    const combos = [];
    const seen = new Map();
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      if (!v || v.spoiler === true) continue;
      const leg = v.legalities || v.legality;
      if (leg && (leg.commander === false || leg.commander === 'not_legal' || leg.commander === 'banned')) continue;
      const rawUses = Array.isArray(v.uses) ? v.uses : (Array.isArray(v.cards) ? v.cards : []);
      if (rawUses.length < 2 || rawUses.length > 5) continue;

      const names = [];
      let ok = true;
      for (let j = 0; j < rawUses.length; j++) {
        const u = rawUses[j];
        const nm = typeof u === 'string' ? u : (u?.card?.name || u?.name || '');
        const hit = state.ready ? findCardByName(nm) : { name: nm };
        if (!hit || !hit.name) { ok = false; break; }
        if (!names.includes(hit.name)) names.push(hit.name);
      }
      if (!ok || names.length < 2) continue;

      const rawReqs = Array.isArray(v.requires) ? v.requires : (Array.isArray(v.templates) ? v.templates : []);
      const reqLabels = [];
      let extra = 0;
      for (let j = 0; j < rawReqs.length; j++) {
        const rq = rawReqs[j];
        const tn = typeof rq === 'string' ? rq : (rq?.template?.name || rq?.name || '');
        const qty = typeof rq === 'object' && Number.isInteger(rq?.quantity) && rq.quantity > 0 ? rq.quantity : 1;
        if (tn) {
          reqLabels.push(qty > 1 ? `${qty}x ${tn}` : tn);
          const lowT = tn.toLowerCase();
          const boardOnly = /nonland permanent.*mana|permanent.*tap.*produce|mana-producing|lands? you control|opponent|cards? in hand|devotion/.test(lowT) && !/cast|bounce|return .* to hand|sacrifice/.test(lowT);
          if (!boardOnly) extra += qty;
        }
      }
      const tc = names.length + extra;
      if (tc > 5) continue;

      const rawProds = Array.isArray(v.produces) ? v.produces : (Array.isArray(v.results) ? v.results : []);
      const resLabels = [];
      for (let j = 0; j < rawProds.length; j++) {
        const pr = rawProds[j];
        const fn = typeof pr === 'string' ? pr : (pr?.feature?.name || pr?.name || '');
        if (fn && !resLabels.includes(fn)) resLabels.push(fn);
      }
      if (!resLabels.length) continue;

      const uIds = names.map(getC).sort((a, b) => a - b);
      const sig = `${uIds.join(',')}|${reqLabels.join(';')}`;
      const pop = Number(v.popularity || 0);
      if (seen.has(sig) && pop <= (combos[seen.get(sig)].pop || 0)) continue;

      const bTag = String(v.bracketTag || v.bracket_tag || '').toUpperCase();
      const joinedRes = resLabels.join(' | ').toLowerCase();
      let b4 = 0;
      if (tc === 2 && !(/you lose the game/.test(joinedRes) && !/win the game|infinite/.test(joinedRes))) {
        if (/\b(infinite|near-infinite|win the game|wins the game|each opponent loses|lose the game|loses the game|draw the game|lock|extra turn|additional combat)\b/.test(joinedRes)) b4 = 1;
        else if (bTag === 'R' || bTag === 'S' || bTag === 'P' || bTag === '4' || bTag === '5') b4 = 1;
      }

      const prereq = [v.notablePrerequisites || '', v.easyPrerequisites || ''].map((s) => String(s || '').trim()).filter(Boolean).join(' ').slice(0, 320) || undefined;
      const entry = {
        id: String(v.id || `c${combos.length}`),
        u: uIds,
        p: resLabels.slice(0, 6).map(getF).filter((x) => x >= 0),
        tc,
        b4: b4 || undefined,
        m: String(v.manaNeeded || '').trim() || undefined,
        rq: reqLabels.length ? reqLabels.join(' + ') : undefined,
        pr: prereq,
        d: String(v.description || '').trim().slice(0, 650) || undefined,
        pop: pop > 0 ? pop : undefined
      };
      if (seen.has(sig)) combos[seen.get(sig)] = entry;
      else { seen.set(sig, combos.length); combos.push(entry); }
    }
    combos.sort((a, b) => (b.pop || 0) - (a.pop || 0));
    return {
      meta: { count: combos.length, updatedAt: new Date().toISOString().slice(0, 10), source: 'commander-spellbook-direct' },
      cards: cardTable,
      features: featTable,
      combos
    };
  }

  function getCachedComboStepsMap() {
    try { return JSON.parse(localStorage.getItem(COMBO_STEPS_CACHE_KEY) || '{}'); } catch (_) { return {}; }
  }

  async function fetchComboDetails(comboId) {
    const idStr = String(comboId || '');
    if (!idStr || idStr.startsWith('bi-')) return null;
    const cached = getCachedComboStepsMap();
    if (cached[idStr]) return cached[idStr];
    if (!navigator.onLine) return null;
    try {
      const res = await fetch(`https://backend.commanderspellbook.com/variants/${encodeURIComponent(idStr)}/`, { headers: { 'Accept': 'application/json' } });
      if (!res.ok) return null;
      const v = await res.json();
      const prereq = [v.notablePrerequisites || '', v.easyPrerequisites || '']
        .map((s) => String(s || '').trim())
        .filter(Boolean)
        .join(' ');
      const steps = String(v.description || '').trim();
      const info = { prerequisites: prereq, steps };
      const keys = Object.keys(cached);
      if (keys.length > 120) delete cached[keys[0]];
      cached[idStr] = info;
      try { localStorage.setItem(COMBO_STEPS_CACHE_KEY, JSON.stringify(cached)); } catch (_) {}
      return info;
    } catch (_) {
      return null;
    }
  }

  let liveDeckCheckTimer = null;
  let lastLiveDeckSig = '';

  function mergeSlimComboDelta(slimDelta, markReadySource = null) {
    if (!slimDelta || !Array.isArray(slimDelta.combos) || !slimDelta.combos.length) return 0;
    const cur = state.comboData || { meta: { source: 'builtin' }, cards: [], features: [], combos: [] };
    const mergedCards = [...(cur.cards || [])];
    const mergedFeats = [...(cur.features || [])];
    const mergedCombos = [...(cur.combos || [])];
    const cMap = new Map(mergedCards.map((n, idx) => [normComboCardKey(n), idx]));
    const fMap = new Map(mergedFeats.map((f, idx) => [String(f).toLowerCase(), idx]));
    const addC = (n) => {
      const k = normComboCardKey(n);
      if (!cMap.has(k)) { cMap.set(k, mergedCards.length); mergedCards.push(n); }
      return cMap.get(k);
    };
    const addF = (f) => {
      const k = String(f).toLowerCase();
      if (!fMap.has(k)) { fMap.set(k, mergedFeats.length); mergedFeats.push(f); }
      return fMap.get(k);
    };
    const seenSigs = new Set(mergedCombos.map((c) => [...(Array.isArray(c) ? (c[1] || []) : (c.u || []))].sort((a, b) => a - b).join(',')));
    let addedCount = 0;
    slimDelta.combos.forEach((sc) => {
      const scU = Array.isArray(sc) ? (sc[1] || []) : (sc.u || []);
      const scP = Array.isArray(sc) ? (sc[2] || []) : (sc.p || []);
      const remappedU = scU.map((idx) => addC(slimDelta.cards[idx])).sort((a, b) => a - b);
      const sKey = remappedU.join(',');
      if (!seenSigs.has(sKey)) {
        seenSigs.add(sKey);
        mergedCombos.push(packComboTuple({
          ...(Array.isArray(sc) ? { id: sc[0], b4: sc[3], pop: sc[4], tc: sc[5], m: sc[6], rq: sc[7] } : sc),
          u: remappedU,
          p: scP.map((idx) => addF(slimDelta.features[idx]))
        }));
        addedCount++;
      }
    });
    if (addedCount > 0 || markReadySource) {
      const nextSrc = markReadySource || (cur.meta?.source && cur.meta.source !== 'builtin' ? cur.meta.source : 'commander-spellbook-live');
      const updated = {
        meta: { count: mergedCombos.length, updatedAt: new Date().toISOString().slice(0, 10), source: nextSrc },
        cards: mergedCards,
        features: mergedFeats,
        combos: mergedCombos
      };
      indexComboPayload(updated);
      idbWriteJsonUtf8('combos_json_v2', slimCombosForLocalIDB(updated)).catch(() => {});
    }
    return addedCount;
  }

  async function checkLiveDeckCombosNow() {
    // Disabled: backend.commanderspellbook.com/find-my-combos blocks browser CORS preflight
    // from GitHub Pages origins. EDH Lite uses the synced offline combos-slim.json database instead.
    return { ok: false, added: 0 };
  }

  function scheduleLiveSpellbookCheck() {
    // No-op: live find-my-combos POST endpoint is CORS-blocked in browsers.
  }

  async function fetchDirectSpellbookBulk() {
    const bulkUrls = [
      'https://json.commanderspellbook.com/variants.json.gz',
      'https://json.commanderspellbook.com/variants.json'
    ];
    for (const bUrl of bulkUrls) {
      try {
        const res = await fetch(bUrl);
        if (!res.ok) continue;
        let rawJson = null;
        const cEnc = (res.headers.get('content-encoding') || '').toLowerCase();
        const cType = (res.headers.get('content-type') || '').toLowerCase();
        const needsGunzip = (bUrl.endsWith('.gz') || cType.includes('gzip')) && !cEnc.includes('gzip');
        if (needsGunzip && typeof DecompressionStream !== 'undefined' && res.body) {
          const ds = res.body.pipeThrough(new DecompressionStream('gzip'));
          const txt = await new Response(ds).text();
          rawJson = JSON.parse(txt);
        } else {
          rawJson = await res.json();
        }
        const compacted = compactRawSpellbookInBrowser(rawJson);
        if (compacted && Array.isArray(compacted.combos) && compacted.combos.length > 100) {
          return compacted;
        }
      } catch (_) {}
    }
    return null;
  }

  async function syncCombosDatabase(force = false) {
    if (state.combosSyncing) return false;
    if (!navigator.onLine) {
      if (force) state.bridge?.showToast?.('Offline — connect to the internet to refresh combos');
      return false;
    }
    state.combosSyncing = true;
    state.combosSyncMsg = 'Checking active deck on Commander Spellbook…';
    state.bridge?.refreshAllViews?.();

    let liveChecked = false;
    let liveAdded = 0;
    let bulkLoaded = false;

    try {
      // 1. Always run an instant live deck check first when user clicks Refresh (or if full DB isn't loaded yet) so brand-new set combos appear in ~1s!
      const activeDeckObj = state.bridge?.activeDeck?.();
      if (activeDeckObj && (force || !state.combosReady)) {
        const liveRes = await checkLiveDeckCombosNow(activeDeckObj, force);
        liveChecked = liveRes.ok;
        liveAdded = liveRes.added;
        if (liveAdded > 0) state.bridge?.refreshAllViews?.();
      }

      // 2. Pull pre-compacted combos-slim.json from repository card-data branch
      state.combosSyncMsg = 'Syncing full offline combo database…';
      state.bridge?.refreshAllViews?.();

      const ver = force
        ? `t_${Date.now()}`
        : encodeURIComponent(state.meta?.combosUpdatedAt || state.meta?.updatedAt || 'v1');

      for (const url of resolveCandidateUrls('combos-slim.json')) {
        try {
          const res = await fetch(`${url}?v=${ver}`, force ? { cache: 'no-store' } : {});
          if (res.ok) {
            const text = await res.text();
            const data = JSON.parse(text);
            if (data && Array.isArray(data.combos) && data.combos.length > 0) {
              // Preserve any live-discovered combos not yet in the weekly snapshot!
              indexComboPayload(data);
              if (activeDeckObj && force) {
                await checkLiveDeckCombosNow(activeDeckObj, true);
              }
              await idbWriteJsonUtf8('combos_json_v2', slimCombosForLocalIDB(state.comboData));
              bulkLoaded = true;
              break;
            }
          }
        } catch (_) {}
      }

      // 3. Fallback: if combos-slim.json wasn't on the repo yet (404), pull Commander Spellbook's official bulk variants.json(.gz) directly!
      if (!bulkLoaded && (!state.combosReady || force)) {
        state.combosSyncMsg = 'Downloading Commander Spellbook bulk catalog…';
        state.bridge?.refreshAllViews?.();
        const directCompacted = await fetchDirectSpellbookBulk();
        if (directCompacted) {
          indexComboPayload(directCompacted);
          if (activeDeckObj) {
            await checkLiveDeckCombosNow(activeDeckObj, true);
          }
          await idbWriteJsonUtf8('combos_json_v2', slimCombosForLocalIDB(state.comboData));
          bulkLoaded = true;
        }
      }

      updateStatusUI();
      if (force) {
        const totalCnt = state.comboData?.combos?.length || 0;
        if (bulkLoaded) {
          state.bridge?.showToast?.(`Combos synced — ${totalCnt.toLocaleString()} combos indexed`);
        } else if (liveChecked) {
          state.bridge?.showToast?.(liveAdded > 0 ? `Found ${liveAdded} new combo variant${liveAdded === 1 ? '' : 's'} for this deck!` : `Deck combos up to date (${totalCnt.toLocaleString()} indexed)`);
        } else {
          state.bridge?.showToast?.('Could not reach Commander Spellbook — using local combo index');
        }
      }
      return bulkLoaded || liveChecked;
    } catch (_) {
      if (force) state.bridge?.showToast?.('Combo refresh failed — check connection');
      return false;
    } finally {
      state.combosSyncing = false;
      state.combosSyncMsg = '';
      state.bridge?.refreshAllViews?.();
    }
  }

  async function loadSetsCatalog() {
    for (const url of resolveCandidateUrls('sets-slim.json')) {
      try {
        const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
        if (res.ok) {
          const sets = await res.json();
          if (Array.isArray(sets) && sets.length) {
            indexSetsMap(sets);
            try { localStorage.setItem(SETS_CACHE_KEY, JSON.stringify(sets)); } catch (_) {}
            return sets;
          }
        }
      } catch (_) {}
    }
    return null;
  }

  async function syncDatabase() {
    if (state.syncPromise) return state.syncPromise;
    if (!navigator.onLine) return false;

    const isColdFirstLoad = !state.ready || state.partial;
    state.syncing = true;
    updateStatusUI();

    if (isColdFirstLoad) {
      emitSyncBanner({
        active: true,
        phase: 'downloading',
        partialReady: false,
        message: 'Loading all cards… prioritizing ramp (MV 1–3) first',
        pct: null,
        etaSec: null,
        loadedBytes: 0,
        totalBytes: 0,
        done: false
      });
    }

    state.syncPromise = (async () => {
      try {
        emitProgress('Downloading compact card database from repository…');
        // Prioritize MV 1–3 ramp staples immediately in parallel on cold first load
        const starterPromise = isColdFirstLoad && !state.partial ? loadStarterRampMV1to3() : null;

        let payload = null;
        let remoteVer = 'v3';
        for (const mUrl of resolveCandidateUrls('meta.json')) {
          try {
            const mRes = await fetch(`${mUrl}?t=${Date.now()}`, { cache: 'no-store' });
            if (mRes.ok) {
              const mJson = await mRes.json();
              remoteVer = mJson.scryfallUpdatedAt || mJson.updatedAt || 'v3';
              break;
            }
          } catch (_) {}
        }

        for (const url of resolveCandidateUrls('cards-slim.json')) {
          try {
            const res = await fetch(`${url}?v=${encodeURIComponent(remoteVer)}`);
            if (res.ok) {
              payload = await readJsonWithProgress(res, ({ loadedBytes, totalBytes, pct, etaSec }) => {
                if (!isColdFirstLoad) return;
                const mb = (loadedBytes / (1024 * 1024)).toFixed(1);
                const partialNote = state.partial ? 'Ramp MV 1–3 ready · ' : '';
                let msg;
                if (pct !== null && totalBytes > 0) {
                  const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);
                  msg = `${partialNote}Loading all cards… ${mb} / ${totalMb} MB (${pct}%)${etaSec ? ` · ~${etaSec}s left` : ''}`;
                } else {
                  msg = `${partialNote}Loading all cards… ${mb} MB downloaded`;
                }
                emitSyncBanner({
                  active: true,
                  phase: 'downloading',
                  partialReady: state.partial,
                  message: msg,
                  pct,
                  etaSec,
                  loadedBytes,
                  totalBytes,
                  done: false
                });
              });
              break;
            }
          } catch (_) {}
        }
        if (starterPromise) { try { await starterPromise; } catch (_) {} }

        // First-run safety net if the GitHub Action hasn't run yet (includes ME1-ME4/VMA Commander cards like Demonic Consultation!)
        if (!payload) {
          emitProgress('Repository snapshot not built yet — downloading initial Commander cards…');
          const bulkRes = await scryfallFetch('https://api.scryfall.com/bulk-data/oracle-cards');
          if (!bulkRes.ok) throw new Error(`Initial download failed (${bulkRes.status})`);
          const bulkMeta = await bulkRes.json();
          const dlUrl = bulkMeta.jsonl_download_uri || bulkMeta.download_uri;
          if (!dlUrl) throw new Error('No bulk download URI returned');
          if (!/^https:\/\/data\.scryfall\.io\//i.test(String(dlUrl))) throw new Error('Unexpected bulk download host');
          const rawRes = await fetch(dlUrl, { headers: SCRYFALL_HEADERS });
          if (!rawRes.ok) throw new Error(`Bulk download failed (${rawRes.status})`);
          let text = '';
          if (dlUrl.includes('.gz') && typeof DecompressionStream !== 'undefined') {
            const ds = rawRes.body.pipeThrough(new DecompressionStream('gzip'));
            text = await new Response(ds).text();
          } else {
            text = await rawRes.text();
          }
          const slimmed = [];
          const trimmed = text.trim();
          const acceptOracle = (c) => c.legalities?.commander === 'legal' && !/^A-/.test(c.name || '') && c.set_type !== 'alchemy';
          if (trimmed.startsWith('[')) {
            JSON.parse(trimmed).forEach((c) => {
              if (acceptOracle(c)) slimmed.push(compactFromRawScryfall(c));
            });
          } else {
            trimmed.split(/\r?\n/).forEach((line) => {
              const s = line.trim().replace(/,$/, '');
              if (!s) return;
              const c = JSON.parse(s);
              if (acceptOracle(c)) slimmed.push(compactFromRawScryfall(c));
            });
          }
          payload = {
            meta: { schemaVersion: 3, count: slimmed.length, updatedAt: new Date().toISOString().slice(0, 10) },
            cards: slimmed
          };
        }

        const cardsArr = Array.isArray(payload) ? payload : (payload.cards || []);
        const meta = payload.meta || { schemaVersion: 3, count: cardsArr.length, updatedAt: new Date().toISOString().slice(0, 10) };

        if (Array.isArray(payload.sets) && payload.sets.length) {
          indexSetsMap(payload.sets);
          try { localStorage.setItem(SETS_CACHE_KEY, JSON.stringify(payload.sets)); } catch (_) {}
          if (state.bridge?.buildBlockGroups && state.bridge?.renderSetsTree) {
            state.bridge.buildBlockGroups(payload.sets);
            state.bridge.ui.allSetsLoaded = true;
            state.bridge.renderSetsTree();
          }
        } else {
          const sets = await loadSetsCatalog();
          if (sets && state.bridge?.buildBlockGroups && state.bridge?.renderSetsTree) {
            state.bridge.buildBlockGroups(sets);
            state.bridge.ui.allSetsLoaded = true;
            state.bridge.renderSetsTree();
          }
        }

        const slimLocalCards = slimCardsForLocalIDB(cardsArr);
        emitProgress(`Storing ${slimLocalCards.length.toLocaleString()} cards permanently on device…`);
        if (isColdFirstLoad) {
          emitSyncBanner({
            active: true,
            phase: 'storing',
            partialReady: state.partial,
            message: `Saving ${slimLocalCards.length.toLocaleString()} cards for offline use…`,
            pct: 99,
            etaSec: null,
            loadedBytes: 0,
            totalBytes: 0,
            done: false
          });
        }
        await Promise.all([
          idbWriteJsonFlat('cards_json_v2', slimLocalCards),
          idbSet('meta_v1', meta)
        ]);
        requestPersistentStorage();
        localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));

        const wasEmpty = !state.ready || state.partial;
        loadIntoMemory(slimLocalCards, meta, { isPartial: false });
        const curDeck = state.bridge?.activeDeck?.();
        const deckCardCnt = (curDeck?.commanders?.length || 0) + (curDeck?.main?.length || 0);
        if (deckCardCnt >= 2 && !state.bridge?.shouldDeferCombos?.()) {
          setTimeout(syncCombosDatabase, 10000);
        } else {
          state.combosHibernated = true;
        }
        emitProgress(`Ready — ${cardsArr.length.toLocaleString()} cards loaded.`);
        if (isColdFirstLoad) {
          emitSyncBanner({
            active: false,
            phase: 'done',
            partialReady: false,
            message: `All ${cardsArr.length.toLocaleString()} cards loaded and saved offline.`,
            pct: 100,
            etaSec: 0,
            loadedBytes: 0,
            totalBytes: 0,
            done: true
          });
        }
        if (wasEmpty && state.bridge?.ui?.hasSearched) {
          state.bridge.runSearch(false);
        }
        return true;
      } catch (err) {
        emitProgress(`Unable to sync card database (${err.message})`);
        if (isColdFirstLoad) {
          emitSyncBanner({
            active: false,
            phase: 'error',
            partialReady: state.partial,
            message: `Unable to finish syncing cards (${err.message})`,
            pct: null,
            etaSec: null,
            loadedBytes: 0,
            totalBytes: 0,
            done: true
          });
        }
        return false;
      } finally {
        state.syncing = false;
        state.syncPromise = null;
        updateStatusUI();
      }
    })();

    return state.syncPromise;
  }

  async function checkBackgroundUpdate(force = false) {
    if (!navigator.onLine || state.syncing) return;
    if (!force && (state.hibernated || document.visibilityState === 'hidden' || state.bridge?.shouldThrottleMemory?.())) return;
    if (!state.ready || state.partial) {
      await syncDatabase();
      return;
    }
    const needsSchemaUpgrade = (state.meta?.schemaVersion || 0) < 3;
    const last = Number(localStorage.getItem(LAST_CHECK_KEY) || 0);
    if (!force && !needsSchemaUpgrade && Date.now() - last < 6 * 60 * 60 * 1000) return;
    localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));

    for (const url of resolveCandidateUrls('meta.json')) {
      try {
        const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) continue;
        const remoteMeta = await res.json();
        const remoteStamp = `${remoteMeta.schemaVersion || 0}:${remoteMeta.scryfallUpdatedAt || remoteMeta.updatedAt || ''}`;
        const localStamp = `${state.meta?.schemaVersion || 0}:${state.meta?.scryfallUpdatedAt || state.meta?.updatedAt || ''}`;
        if ((remoteStamp !== localStamp && (remoteMeta.scryfallUpdatedAt || remoteMeta.updatedAt)) || (remoteMeta.schemaVersion && remoteMeta.schemaVersion !== state.meta?.schemaVersion)) {
          await syncDatabase();
        } else if (!state.combosReady && Number(remoteMeta.combosCount || 0) > 0) {
          syncCombosDatabase();
        }
        return;
      } catch (_) {}
    }
  }

  function hibernateMemory(level = 'deep') {
    state.lastSorted = [];
    state.pageOffset = 0;
    if (level === 'combos') {
      if (state.combosReady) {
        indexComboPayload(null);
        state.combosHibernated = true;
        updateStatusUI();
      }
      return;
    }
    state.cards = [];
    state.byName.clear();
    state.vendorPrices = null;
    state.printingsCache.clear();
    state.liveScryfallPrices.clear();
    indexComboPayload(null);
    state.ready = false;
    state.hibernated = true;
    state.combosHibernated = true;
    updateStatusUI();
  }

  function activeDeckNeedsCombos() {
    const d = state.bridge?.activeDeck?.();
    if (!d) return false;
    return ((d.commanders?.length || 0) + (d.main?.length || 0)) >= 2;
  }

  async function hydrateCombosFromIDB() {
    if (state.combosReady || state.combosSyncing || state.hibernated) return state.combosReady;
    if (state.combosWakePromise) return state.combosWakePromise;
    state.combosWakePromise = (async () => {
      try {
        const { data: parsedCombos, format } = await idbReadJson('combos_json_v2');
        if (state.hibernated) return false;
        if (parsedCombos && Array.isArray(parsedCombos.combos) && parsedCombos.combos.length) {
          const needsRewrite = combosNeedCompaction(parsedCombos, format);
          indexComboPayload(parsedCombos);
          state.combosHibernated = false;
          if (needsRewrite) {
            setTimeout(() => {
              if (state.comboData && state.combosReady) {
                idbWriteJsonUtf8('combos_json_v2', slimCombosForLocalIDB(state.comboData)).catch(() => {});
              }
            }, 4500);
          }
          updateStatusUI();
          state.bridge?.refreshAllViews?.();
          return true;
        }
        const legacyCombos = await idbGet('combos_v1');
        if (state.hibernated) return false;
        if (legacyCombos && Array.isArray(legacyCombos.combos) && legacyCombos.combos.length) {
          indexComboPayload(legacyCombos);
          state.combosHibernated = false;
          idbWriteJsonUtf8('combos_json_v2', slimCombosForLocalIDB(state.comboData)).catch(() => {});
          idbSet('combos_v1', null).catch(() => {});
          updateStatusUI();
          state.bridge?.refreshAllViews?.();
          return true;
        }
      } catch (_) {}
      return false;
    })().finally(() => {
      state.combosWakePromise = null;
    });
    return state.combosWakePromise;
  }

  async function wakeFromHibernation(opts = {}) {
    const skipCombos = Boolean((opts && opts.skipCombos) || !activeDeckNeedsCombos());
    if (state.ready) {
      state.hibernated = false;
      if (!skipCombos && state.combosHibernated && !state.combosReady) {
        setTimeout(() => hydrateCombosFromIDB(), 250);
      }
      return true;
    }
    if (state.wakePromise) return state.wakePromise;
    state.wakePromise = (async () => {
      try {
        emitProgress('Waking local card database…');
        const [{ data: cardsArr, format }, savedMeta] = await Promise.all([
          idbReadJson('cards_json_v2'),
          idbGet('meta_v1')
        ]);
        const isWake = state.wasBootedOnce;
        if (Array.isArray(cardsArr) && cardsArr.length) {
          const needsRewrite = cardsNeedCompaction(cardsArr, format);
          loadIntoMemory(cardsArr, savedMeta, { isWake });
          if (needsRewrite) {
            setTimeout(() => idbWriteJsonFlat('cards_json_v2', slimCardsForLocalIDB(cardsArr)).catch(() => {}), 5000);
          }
        } else {
          const legacyCards = await idbGet('cards_v1');
          if (Array.isArray(legacyCards) && legacyCards.length) {
            loadIntoMemory(legacyCards, savedMeta, { isWake });
          } else {
            state.hibernated = false;
            return await syncDatabase();
          }
        }
        if (!skipCombos) {
          const scheduleIdle = window.requestIdleCallback
            ? (fn) => window.requestIdleCallback(fn, { timeout: 3000 })
            : (fn) => setTimeout(fn, 600);
          scheduleIdle(() => {
            hydrateCombosFromIDB().then((ok) => {
              if (!ok && !state.combosReady && !state.hibernated && !state.bridge?.shouldDeferCombos?.()) {
                setTimeout(syncCombosDatabase, 6000);
              }
            });
          });
        } else {
          state.combosHibernated = true;
        }
        return state.ready;
      } catch (_) {
        return false;
      } finally {
        state.wakePromise = null;
        updateStatusUI();
      }
    })();
    return state.wakePromise;
  }

  async function ensureReady(onProgress) {
    if (state.ready) return true;
    if (onProgress) state.progressListeners.add(onProgress);
    try {
      if (state.hibernated) {
        return await wakeFromHibernation({ skipCombos: Boolean(state.bridge?.shouldDeferCombos?.()) });
      }
      if (state.bootPromise) await state.bootPromise;
      if (state.ready) return true;
      if (state.hibernated) {
        return await wakeFromHibernation({ skipCombos: Boolean(state.bridge?.shouldDeferCombos?.()) });
      }
      return await syncDatabase();
    } finally {
      if (onProgress) state.progressListeners.delete(onProgress);
    }
  }

  // Passive, zero-config status indicator (shows sync progress on first launch, ready count, and automatic offline status when connection drops)
  let badgeEl = null;

  const ICON_WIFI_ON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><circle cx="12" cy="20" r="1.2" fill="currentColor" stroke="none"/></svg>';
  const ICON_WIFI_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="2" y1="2" x2="22" y2="22"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M2 8.82a15 15 0 0 1 4.17-2.65"/><path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76"/><path d="M16.85 11.25a10 10 0 0 1 2.22 1.68"/><path d="M5 12.86a10 10 0 0 1 5.17-2.89"/><circle cx="12" cy="20" r="1.2" fill="currentColor" stroke="none"/></svg>';
  const ICON_WIFI_SYNC = '<svg class="conn-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.22-8.56"/></svg>';

  function injectPassiveBadge() {
    const style = document.createElement('style');
    style.textContent = `
      @keyframes connSpin { to { transform: rotate(360deg); } }
      .conn-status-icon {
        display: inline-flex; align-items: center; justify-content: center;
        width: 28px; height: 28px; padding: 0;
        border-radius: 999px; border: 1px solid var(--border); background: var(--surface-2);
        color: var(--text-muted); user-select: none; flex-shrink: 0; cursor: pointer;
        transition: background 0.15s, border-color 0.15s, color 0.15s;
      }
      .conn-status-icon svg { width: 15px; height: 15px; display: block; }
      .conn-status-icon svg.conn-spin { animation: connSpin 0.85s linear infinite; }
      .conn-status-icon.online { border-color: rgba(34,197,94,0.45); background: rgba(34,197,94,0.12); color: #4ade80; }
      [data-theme="light"] .conn-status-icon.online { background: #dcfce7; color: #15803d; border-color: #86efac; }
      .conn-status-icon.offline { border-color: var(--gold-border); background: var(--gold-soft); color: var(--gold-text); }
      .conn-status-icon.syncing { border-color: var(--accent); background: var(--accent-soft); color: var(--accent-text); }
      @media (max-width: 720px) {
        .conn-status-icon { width: 32px; height: 32px; }
        .conn-status-icon svg { width: 16px; height: 16px; }
      }
      [data-ui-scale="large"] .conn-status-icon { width: 34px; height: 34px; }
      [data-ui-scale="large"] .conn-status-icon svg { width: 17px; height: 17px; }
    `;
    document.head.appendChild(style);

    const mount = document.getElementById('topbarConnBadge') || document.querySelector('.brand-group');
    if (mount) {
      if (mount.id === 'topbarConnBadge') {
        badgeEl = mount;
        badgeEl.className = 'conn-status-icon';
      } else {
        badgeEl = document.createElement('span');
        badgeEl.className = 'conn-status-icon';
        mount.appendChild(badgeEl);
      }
      badgeEl.setAttribute('role', 'button');
      badgeEl.setAttribute('tabindex', '0');
      const showConnToast = () => {
        if (badgeEl?.dataset?.statusToast) state.bridge?.showToast?.(badgeEl.dataset.statusToast);
        if (navigator.onLine && typeof state.connectivityProber === 'function') {
          try { state.connectivityProber(); } catch (_) {}
        }
      };
      badgeEl.addEventListener('click', showConnToast);
      badgeEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showConnToast(); }
      });
    }
  }

  function isEffectivelyOnline() {
    return Boolean(navigator.onLine && state.serverOnline);
  }

  function setServerOnline(isUp) {
    const next = Boolean(isUp);
    const wasOnline = isEffectivelyOnline();
    state.serverOnline = next;
    updateStatusUI();
    if (!wasOnline && isEffectivelyOnline()) {
      checkBackgroundUpdate(false);
      autoCacheActiveDeckArt();
    }
  }

  function updateStatusUI() {
    if (!badgeEl) return;
    const offline = !isEffectivelyOnline();
    badgeEl.classList.remove('online', 'offline', 'syncing');

    const cCnt = state.comboData?.combos?.length || 0;
    const dbSummary = state.hibernated
      ? 'Memory Saver active (database sleeping in this tab)'
      : (state.ready
        ? `${state.cards.length.toLocaleString()} cards${cCnt ? ` & ${cCnt.toLocaleString()} combos` : ''} stored offline`
        : 'Preparing local card database');

    if (offline) {
      badgeEl.innerHTML = ICON_WIFI_OFF;
      badgeEl.classList.add('offline');
      const msg = state.ready ? `Offline · Ready (${dbSummary})` : 'Offline · Connect once to download card DB';
      badgeEl.title = msg;
      badgeEl.setAttribute('aria-label', msg);
      badgeEl.dataset.statusToast = msg;
    } else if (state.syncing || state.partial || state.combosSyncing || state.vendorPricesSyncing) {
      badgeEl.innerHTML = ICON_WIFI_SYNC;
      badgeEl.classList.add('syncing');
      const msg = state.partial
        ? `Syncing all Commander cards… (${state.cards.length.toLocaleString()} ramp MV 1–3 ready)`
        : (state.syncing
          ? 'Syncing Commander card database…'
          : (state.combosSyncing
            ? 'Syncing Commander Spellbook combos…'
            : 'Syncing market price data…'));
      badgeEl.title = msg;
      badgeEl.setAttribute('aria-label', msg);
      badgeEl.dataset.statusToast = msg;
    } else {
      badgeEl.innerHTML = ICON_WIFI_ON;
      badgeEl.classList.add('online');
      const msg = `Online · ${dbSummary}`;
      badgeEl.title = msg;
      badgeEl.setAttribute('aria-label', msg);
      badgeEl.dataset.statusToast = msg;
    }
  }

  let pendingWsState = null;
  let wsSaveTimer = null;

  function flushPendingWorkspace() {
    if (!pendingWsState) return;
    const toWrite = pendingWsState;
    pendingWsState = null;
    clearTimeout(wsSaveTimer);
    wsSaveTimer = null;
    idbSet('workspace_state_v3', JSON.stringify(toWrite)).catch(() => {});
  }

  window.EDHLiteOffline = {
    init(bridge) {
      state.bridge = bridge;
      state.serverOnline = Boolean(navigator.onLine);
      try {
        const cachedSets = JSON.parse(localStorage.getItem(SETS_CACHE_KEY) || 'null');
        if (Array.isArray(cachedSets)) indexSetsMap(cachedSets);
      } catch (_) {}
      injectPassiveBadge();
      updateStatusUI();

      window.addEventListener('pagehide', flushPendingWorkspace);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushPendingWorkspace();
      });

      window.addEventListener('online', () => {
        if (typeof state.connectivityProber === 'function') {
          try { state.connectivityProber(); } catch (_) {}
        } else {
          setServerOnline(true);
        }
      });
      window.addEventListener('offline', () => {
        setServerOnline(false);
      });

      // Hydrate unlimited workspace state from IndexedDB if newer than 5MB-capped localStorage
      idbGet('workspace_state_v3').then((rawWs) => {
        if (typeof rawWs === 'string' && rawWs.length > 2 && bridge.adoptWorkspaceFromIDB) {
          try { bridge.adoptWorkspaceFromIDB(JSON.parse(rawWs)); } catch (_) {}
        }
      }).catch(() => {});

      // Seed builtin combos immediately so combo auditing works on frame 1, then hydrate full IndexedDB combos on demand
      indexComboPayload(null);

      // Multi-tab failsafe: if 5+ EDH Lite tabs are already open, keep this extra tab hibernated (<3 MB RAM) until explicitly woken!
      if (bridge?.shouldPauseInitialBoot?.()) {
        state.hibernated = true;
        state.combosHibernated = true;
        updateStatusUI();
        state.bootPromise = Promise.resolve(false);
        return;
      }

      // Zero-gzip fast boot from slimmed flat JSON string in IndexedDB (~70-100ms, 31% less JSON to parse than v127)
      state.bootPromise = (async () => {
        try {
          const deferCombos = Boolean(bridge?.shouldDeferCombos?.() || !activeDeckNeedsCombos());
          const [{ data: cardsArr, format }, savedMeta] = await Promise.all([
            idbReadJson('cards_json_v2'),
            idbGet('meta_v1')
          ]);

          // Load cards FIRST before parsing combos so Search & Card Art are responsive on frame 1
          if (Array.isArray(cardsArr) && cardsArr.length) {
            const needsRewrite = cardsNeedCompaction(cardsArr, format);
            loadIntoMemory(cardsArr, savedMeta);
            requestPersistentStorage();
            if (needsRewrite) {
              setTimeout(() => {
                idbWriteJsonFlat('cards_json_v2', slimCardsForLocalIDB(cardsArr)).catch(() => {});
              }, 3500);
            }
          } else {
            const legacyCards = await idbGet('cards_v1');
            if (Array.isArray(legacyCards) && legacyCards.length) {
              loadIntoMemory(legacyCards, savedMeta);
              requestPersistentStorage();
              setTimeout(() => {
                idbWriteJsonFlat('cards_json_v2', slimCardsForLocalIDB(legacyCards))
                  .then(() => idbSet('cards_v1', null))
                  .catch(() => {});
              }, 4000);
            } else {
              return syncDatabase();
            }
          }

          if (deferCombos) {
            state.combosHibernated = true;
          } else {
            // Hydrate or sync combos AFTER cards & initial card art have settled
            const scheduleIdle = window.requestIdleCallback
              ? (fn) => window.requestIdleCallback(fn, { timeout: 4000 })
              : (fn) => setTimeout(fn, 1200);

            scheduleIdle(() => {
              if (state.hibernated || bridge?.shouldDeferCombos?.() || !activeDeckNeedsCombos()) {
                state.combosHibernated = true;
                return;
              }
              hydrateCombosFromIDB().then((ok) => {
                if (!ok && !state.combosReady && !state.hibernated) {
                  setTimeout(syncCombosDatabase, 8000);
                }
              });
            });
          }

          setTimeout(() => checkBackgroundUpdate(false), (savedMeta?.schemaVersion || 0) < 3 ? 2000 : 12000);
          return true;
        } catch (_) {}
        return syncDatabase();
      })();
    },
    isOnline: isEffectivelyOnline,
    setServerOnline,
    setConnectivityProber(fn) {
      state.connectivityProber = typeof fn === 'function' ? fn : null;
    },
    isReady: () => state.ready,
    isFullReady: () => Boolean(state.ready && !state.partial),
    isPartial: () => Boolean(state.partial),
    subscribeSyncBanner(fn) {
      if (typeof fn !== 'function') return () => {};
      state.syncBannerListeners.add(fn);
      if (state.lastSyncBanner) {
        try { fn(state.lastSyncBanner); } catch (_) {}
      }
      return () => state.syncBannerListeners.delete(fn);
    },
    isHibernated: () => state.hibernated,
    isCombosHibernated: () => state.combosHibernated,
    hibernate: hibernateMemory,
    wake: wakeFromHibernation,
    wakeCombos: hydrateCombosFromIDB,
    isCombosReady: () => state.combosReady,
    getComboMeta: () => ({
      ready: state.combosReady,
      hibernated: state.combosHibernated,
      syncing: state.combosSyncing,
      syncMsg: state.combosSyncMsg || '',
      count: state.comboData?.combos?.length || 0,
      source: state.comboData?.meta?.source || 'builtin'
    }),
    analyzeDeckCombos,
    fetchComboDetails,
    syncCombosDatabase,
    ensureReady,
    canSearchLocally: () => state.ready,
    searchLocally,
    findCardByName,
    findFuzzyCardByName,
    ensureVendorPrices,
    lookupVendorPrice,
    hydrateDeckScryfallPrices,
    hydrateMissingPrintOverrides,
    fetchCardPrintings,
    getVendorPricesMeta: () => ({
      loaded: Boolean(state.vendorPrices && Object.keys(state.vendorPrices.cards || {}).length > 0),
      syncing: state.vendorPricesSyncing,
      updatedAt: state.vendorPrices?.meta?.updatedAt || '',
      cardsCount: state.vendorPrices?.meta?.cardsCount || 0
    }),
    loadSetsCatalog,
    getCachedSets() {
      try {
        const parsed = JSON.parse(localStorage.getItem(SETS_CACHE_KEY) || 'null');
        if (Array.isArray(parsed)) indexSetsMap(parsed);
        return parsed;
      } catch (_) { return null; }
    },
    cacheSets(sets) {
      if (Array.isArray(sets)) indexSetsMap(sets);
      try { localStorage.setItem(SETS_CACHE_KEY, JSON.stringify(sets)); } catch (_) {}
    },
    getSetNameByCode(code) {
      if (!code) return '';
      if (state.setNamesByCode.size === 0) {
        try {
          const cached = JSON.parse(localStorage.getItem(SETS_CACHE_KEY) || 'null');
          if (Array.isArray(cached)) indexSetsMap(cached);
        } catch (_) {}
      }
      return state.setNamesByCode.get(String(code).toLowerCase()) || '';
    },
    async loadSavedWorkspace() {
      try {
        const raw = await idbGet('workspace_state_v3');
        return typeof raw === 'string' && raw.length > 2 ? JSON.parse(raw) : null;
      } catch (_) {
        return null;
      }
    },
    saveWorkspace(stateObj) {
      pendingWsState = stateObj;
      clearTimeout(wsSaveTimer);
      wsSaveTimer = setTimeout(flushPendingWorkspace, 250);
      return Promise.resolve(true);
    }
  };
})();
