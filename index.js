// SPDX-License-Identifier: MIT
// 1071.engine unified index. CJS: require('1071.engine') -> {tick,visibility,...}
// Browser: load module classic scripts first, then this file -> Engine1071.
(function(root){
'use strict';
var VERSION='0.18.0';
var api={version:VERSION,VERSION:VERSION};
if(typeof module!=='undefined'&&module.exports){
  api.tick=require('./tick-core.js');
  api.visibility=require('./visibility.js');
  api.footfall=require('./footfall.js');
  api.weapons=require('./weapons.js');
  api.match=require('./match.js');
  api.controller=require('./controller.js');
  api.bots=require('./bots.js');
  api.lobby=require('./lobby.js');
  api.gore=require('./gore.js');
  api.world=require('./world.js');
  module.exports=api;
}else{
  api.tick=root.Engine1071Tick;
  api.visibility=root.Engine1071Visibility;
  api.footfall=root.Engine1071Footfall;
  api.weapons=root.Engine1071Weapons;
  api.match=root.Engine1071Match;
  api.controller=root.Engine1071Controller;
  api.bots=root.Engine1071Bots;
  api.lobby=root.Engine1071Lobby;
  api.gore=root.Engine1071Gore;
  api.world=root.Engine1071World;
  root.Engine1071=api;
}
})(typeof self!=='undefined'?self:this);
