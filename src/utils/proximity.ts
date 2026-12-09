// Display-only heuristic. NOT a traffic safety / collision risk classification.
export type ProximityColor='red'|'yellow'|'green'|'uncertain';
export function proximityColor(distanceMeters:number,ownAccuracy:number|null,otherAccuracy:number):ProximityColor {
 if(!Number.isFinite(distanceMeters)||distanceMeters<0||distanceMeters>1000)return 'uncertain';
 if(ownAccuracy===null||ownAccuracy>35||otherAccuracy>35)return 'uncertain';
 const uncertainty=ownAccuracy+otherAccuracy;
 if(distanceMeters<=80)return distanceMeters+uncertainty<=80?'red':'uncertain';
 if(distanceMeters<=250)return distanceMeters-uncertainty>80&&distanceMeters+uncertainty<=250?'yellow':'uncertain';
 return distanceMeters-uncertainty>250?'green':'uncertain';
}

/**
 * Formats distance honestly: when distance < combined GPS uncertainty sqrt(ownAcc^2 + otherAcc^2),
 * returns "< X m" where X is combined rounded up to the next 5 m (minimum 5 m).
 */
export function formatVehicleDistance(
 distanceMeters:number,
 ownAccuracy:number|null=null,
 otherAccuracy=0
):string {
 if(!Number.isFinite(distanceMeters)||distanceMeters<0)return '— m';
 const combined=
  ownAccuracy!==null&&Number.isFinite(ownAccuracy)&&Number.isFinite(otherAccuracy)
   ?Math.hypot(ownAccuracy,otherAccuracy)
   :Number.isFinite(otherAccuracy)&&otherAccuracy>0
    ?otherAccuracy
    :0;
 if(combined>0&&distanceMeters<combined){
  const roundedUp=Math.max(5,Math.ceil(combined/5)*5);
  return `< ${roundedUp} m`;
 }
 return `${Math.round(distanceMeters)} m`;
}
