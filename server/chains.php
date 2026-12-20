<?php
declare(strict_types=1);
// Public OSM bundles and bounded worldwide discovery. No user identities or GPS history.
function chain_bundle(array $register,array $input):array {
    if(($register['schema']??null)!==1||($register['coverage']??'')!=='NL'||!is_array($register['chains']??null))throw new RuntimeException('Register unavailable');
    $requested=$input['chains']??null;
    if(($input['schema']??null)!==1||!is_array($requested)||!array_is_list($requested)||count($requested)>20||!count($requested))throw new InvalidArgumentException('invalid_request');
    if(array_diff(array_keys($input),['schema','chains']))throw new InvalidArgumentException('unexpected_fields');
    $result=[];$seen=[];
    foreach($requested as $query){
        if(!is_array($query)||array_diff(array_keys($query),['id','version']))throw new InvalidArgumentException('invalid_chain');
        $id=$query['id']??null;$version=$query['version']??'';
        if(!is_string($id)||!preg_match('/\AQ[1-9][0-9]*\z/',$id)||isset($seen[$id])||!is_string($version)||($version!==''&&!preg_match('/\Av1-[a-f0-9]{24}\z/',$version)))throw new InvalidArgumentException('invalid_chain');
        $seen[$id]=true;$chain=$register['chains'][$id]??null;
        if(!$chain)throw new InvalidArgumentException('chain_unavailable');
        $base=['id'=>$id,'version'=>$chain['version'],'from'=>$version];
        if($version===$chain['version']){$result[]=[...$base,'mode'=>'unchanged'];continue;}
        $previous=null;foreach($chain['history']??[] as $old)if($old['version']===$version)$previous=$old;
        if(!$previous){$result[]=[...$base,'mode'=>'full','rows'=>$chain['rows'],'removed'=>[]];continue;}
        $before=[];foreach($previous['rows'] as $row)$before[$row[0]]=$row;
        $now=[];$changed=[];foreach($chain['rows'] as $row){$now[$row[0]]=true;if(($before[$row[0]]??null)!==$row)$changed[]=$row;}
        $result[]=[...$base,'mode'=>'delta','rows'=>$changed,'removed'=>array_values(array_diff(array_keys($before),array_keys($now)))];
    }
    return ['schema'=>1,'coverage'=>'NL','attribution'=>'© OpenStreetMap contributors','license'=>'https://opendatacommons.org/licenses/odbl/1-0/','chains'=>$result];
}
function chain_validate_register(array $register):void {
    if(($register['schema']??null)!==1||($register['coverage']??'')!=='NL'||!is_array($register['chains']??null)||!count($register['chains'])||count($register['chains'])>20)throw new RuntimeException('Invalid register');
    foreach($register['chains'] as $id=>$chain){
        if(!preg_match('/\AQ[1-9][0-9]*\z/',(string)$id)||!is_array($chain)||!preg_match('/\Av1-[a-f0-9]{24}\z/',$chain['version']??'')||!is_array($chain['rows']??null)||!array_is_list($chain['rows'])||count($chain['rows'])>50000||!is_array($chain['history']??null)||count($chain['history'])>3)throw new RuntimeException('Invalid chain');
        foreach([$chain,...$chain['history']] as $snapshot){
            if(!is_array($snapshot)||!preg_match('/\Av1-[a-f0-9]{24}\z/',$snapshot['version']??'')||!is_array($snapshot['rows']??null)||!array_is_list($snapshot['rows'])||count($snapshot['rows'])>50000)throw new RuntimeException('Invalid snapshot');
            $seen=[];
            foreach($snapshot['rows'] as $row){
                if(!is_array($row)||!array_is_list($row)||count($row)!==11||!is_string($row[0])||!preg_match('/\A[A-Za-z0-9_-]{12}\z/',$row[0])||isset($seen[$row[0]])||!is_string($row[1])||!preg_match('/\A(node|way|relation)\/[1-9][0-9]*\z/',$row[1])||!is_string($row[2])||!preg_match('/\A[A-Za-z0-9_-]{6}\z/',$row[2])||!in_array($row[7],['active','possibly-closed'],true)||!is_int($row[8])||$row[8]<1)throw new RuntimeException('Invalid branch');
                if(($row[3]!==null||$row[4]!==null)&&(!is_int($row[3])||!is_int($row[4])||abs($row[3])>90000000||abs($row[4])>180000000))throw new RuntimeException('Invalid coordinates');
                foreach([5,6,9,10] as $field)if(!is_string($row[$field])||strlen($row[$field])>2000)throw new RuntimeException('Invalid branch text');
                $seen[$row[0]]=true;
            }
        }
    }
}
function chain_register(string $path, ?callable $download=null, ?int $clock=null, ?callable $validate=null,string $source='register-v1.json',int $maxBytes=8000000):array {
    $validate??='chain_validate_register';
    $now=$clock??time();$directory=dirname($path);clearstatcache(true,$path);clearstatcache(true,$path.'.checked');
    if(!is_dir($directory)&&!mkdir($directory,0700,true)&&!is_dir($directory))throw new RuntimeException('Storage unavailable');
    if(is_link($path)||is_link($path.'.lock')||is_link($path.'.checked'))throw new RuntimeException('Invalid storage');
    if(!is_file($directory.'/.htaccess')&&file_put_contents($directory.'/.htaccess',"Require all denied\n",LOCK_EX)===false)throw new RuntimeException('Private storage unavailable');
    $lock=fopen($path.'.lock','c');if(!$lock)throw new RuntimeException('Lock unavailable');
    try{
        if(!flock($lock,LOCK_EX))throw new RuntimeException('Lock unavailable');
        $cached=is_file($path)?json_decode(file_get_contents($path),true,128,JSON_THROW_ON_ERROR):null;
        $due=!is_file($path)||$now-(filemtime($path)?:0)>=30*86400;
        // A missing initial register should recover promptly once it is published.
        $retry=!is_file($path.'.checked')||$now-(filemtime($path.'.checked')?:0)>=($cached?3600:60);
        if($due&&$retry){
            touch($path.'.checked',$now);
            try{
                $raw=$download?$download():file_get_contents('https://raw.githubusercontent.com/Stefan-van-Dijk/sharon/data/osm-chains-nl/'.$source,false,
                    stream_context_create(['http'=>['timeout'=>28,'follow_location'=>0,'header'=>"User-Agent: Sharon-chain-register/1.0\r\n"]]),0,$maxBytes+1);
                if(!is_string($raw)||strlen($raw)>$maxBytes)throw new RuntimeException('Register download failed');
                $fresh=json_decode($raw,true,128,JSON_THROW_ON_ERROR);
                if(!is_array($fresh))throw new RuntimeException('Invalid register');
                $validate($fresh);
                $temporary=$path.'.'.bin2hex(random_bytes(6)).'.tmp';
                if(file_put_contents($temporary,$raw,LOCK_EX)===false)throw new RuntimeException('Commit failed');
                @chmod($temporary,0600);
                if(!rename($temporary,$path)){@unlink($temporary);throw new RuntimeException('Commit failed');}
                touch($path,$now);$cached=$fresh;
            }catch(Throwable $e){if(!$cached)throw $e;}
        }
        if(!$cached)throw new RuntimeException('Register unavailable');
        return $cached;
    }finally{flock($lock,LOCK_UN);fclose($lock);}
}
function chain_validate_browse(array $data):void {
    if(($data['schema']??null)!==1||($data['coverage']??'')!=='NL'||!preg_match('/\Av1-[a-f0-9]{24}\z/',$data['version']??'')||!is_array($data['chains']??null)||!is_array($data['points']??null)||!is_array($data['detailFiles']??null)||count($data['points'])>500000)throw new RuntimeException('Invalid browse register');
    $chains=[];foreach($data['chains'] as $chain){if(!is_array($chain)||!is_string($chain['id']??null)||!preg_match('/\A(Q[1-9][0-9]*|b-[a-f0-9]{16})\z/',$chain['id'])||!is_string($chain['name']??null)||strlen($chain['name'])>2000)throw new RuntimeException('Invalid browse chain');$chains[$chain['id']]=true;}
    foreach($data['detailFiles'] as $prefix=>$hash)if(!preg_match('/\A[A-Za-z0-9_-]\z/',(string)$prefix)||!is_string($hash)||!preg_match('/\A[a-f0-9]{64}\z/',$hash))throw new RuntimeException('Invalid detail reference');
    $seen=[];foreach($data['points'] as $row){if(!is_array($row)||count($row)!==6||!is_string($row[0])||!preg_match('/\A[A-Za-z0-9_-]{12}\z/',$row[0])||isset($seen[$row[0]])||($row[1]!==''&&!isset($chains[$row[1]]))||!is_int($row[2])||!is_int($row[3])||abs($row[2])>180000000||abs($row[3])>90000000||!is_string($row[4])||strlen($row[4])>2000||!preg_match('/\A(node|way|relation)\/[1-9][0-9]*\z/',$row[5])||!isset($data['detailFiles'][$row[0][0]]))throw new RuntimeException('Invalid browse point');$seen[$row[0]]=true;}
}
function chain_browse_query(array $data,array $input):array {
    $action=$input['action']??'';
    $base=['schema'=>1,'coverage'=>'NL','version'=>$data['version']];
    if($action==='catalog'){
        if(array_diff(array_keys($input),['schema','action']))throw new InvalidArgumentException('unexpected_fields');
        return [...$base,'chains'=>$data['chains']];
    }
    if($action!=='map'||array_diff(array_keys($input),['schema','action','bounds','chainId']))throw new InvalidArgumentException('invalid_request');
    $bounds=$input['bounds']??null;$chain=$input['chainId']??'';
    if(!is_array($bounds)||!array_is_list($bounds)||count($bounds)!==4||!is_string($chain))throw new InvalidArgumentException('invalid_bounds');
    foreach($bounds as $v)if((!is_float($v)&&!is_int($v))||!is_finite((float)$v))throw new InvalidArgumentException('invalid_bounds');
    [$west,$south,$east,$north]=$bounds;
    if($west< -180||$east>180||$south< -90||$north>90||$west>=$east||$south>=$north||$east-$west>1||$north-$south>0.5)throw new InvalidArgumentException('zoom_required');
    $rows=[];$truncated=false;
    foreach($data['points'] as $row){if($chain!==''&&$row[1]!==$chain)continue;if($row[2]<$west*1e6||$row[2]>$east*1e6||$row[3]<$south*1e6||$row[3]>$north*1e6)continue;if(count($rows)>=2000){$truncated=true;break;}$rows[]=$row;}
    return [...$base,'points'=>$rows,'truncated'=>$truncated];
}
function chain_browse_detail(array $data,string $id,string $directory,?callable $download=null):array {
    if(!preg_match('/\A[A-Za-z0-9_-]{12}\z/',$id))throw new InvalidArgumentException('invalid_branch');
    $row=null;foreach($data['points'] as $p)if($p[0]===$id){$row=$p;break;}if(!$row)throw new InvalidArgumentException('branch_unavailable');
    $name=$id[0].'-'.$data['detailFiles'][$id[0]].'.json';$path=$directory.'/'.$name;
    if(!is_dir($directory)&&!mkdir($directory,0700,true)&&!is_dir($directory))throw new RuntimeException('Storage unavailable');
    if(is_link($directory)||is_link($path))throw new RuntimeException('Invalid storage');
    if(!is_file($path)){
        $raw=$download?$download($name):file_get_contents('https://raw.githubusercontent.com/Stefan-van-Dijk/sharon/data/osm-chains-nl/browse-details/'.$name,false,stream_context_create(['http'=>['timeout'=>28,'follow_location'=>0]]),0,2000001);
        if(!is_string($raw)||strlen($raw)>2000000||!hash_equals($data['detailFiles'][$id[0]],hash('sha256',$raw)))throw new RuntimeException('Incomplete details');
        $temp=$path.'.'.bin2hex(random_bytes(6)).'.tmp';if(file_put_contents($temp,$raw,LOCK_EX)===false)throw new RuntimeException('Commit failed');@chmod($temp,0600);if(!rename($temp,$path)){@unlink($temp);throw new RuntimeException('Commit failed');}
    }
    $details=json_decode(file_get_contents($path),true,32,JSON_THROW_ON_ERROR);$detail=$details[$id]??null;
    if(!is_array($detail)||($detail['sourceRef']??null)!==$row[5]||($detail['chainId']??null)!==$row[1])throw new RuntimeException('Invalid detail');
    return ['schema'=>1,'version'=>$data['version'],'detail'=>$detail];
}
// Installed immutable geographic bundles reuse the existing API and board payload.
// Four-character cells use the same 64x64 hierarchy as EnvironmentIdentifier.
function shop_tile_read(string $directory,string $name):array {
    if(!preg_match('/\A(tile|identity|detail)-[A-Za-z0-9_-]{2,4}-([a-f0-9]{64})\.json\z/',$name,$m))throw new RuntimeException('Invalid tile');
    $path=$directory.'/'.$name;if(is_link($path)||!is_file($path)||filesize($path)>2000000)throw new RuntimeException('Tile unavailable');
    $raw=file_get_contents($path);if(!hash_equals($m[2],hash('sha256',$raw)))throw new RuntimeException('Invalid tile hash');
    return json_decode($raw,true,32,JSON_THROW_ON_ERROR);
}
function shop_manifest(string $directory):?array {
    $path=$directory.'/manifest.json';if(!is_file($path))return null;
    if(is_link($directory)||is_link($path)||filesize($path)>16000000)throw new RuntimeException('Invalid manifest');
    $m=json_decode(file_get_contents($path),true,32,JSON_THROW_ON_ERROR);
    if(($m['schema']??null)!==2||!preg_match('/\Av1-[a-f0-9]{24}\z/',$m['version']??'')||!is_array($m['tiles']??null)||!is_array($m['details']??null)||!is_array($m['identities']??null))throw new RuntimeException('Invalid manifest');
    return $m;
}
function shop_identity(string $ref,string $directory,?array $manifest):?array {
    $name=$manifest['identities'][substr(hash('sha256',$ref),0,2)]??null;
    return $name?(shop_tile_read($directory,$name)[$ref]??null):null;
}
function shop_tile_query(array $m,array $input,string $directory):array {
    $base=['schema'=>1,'coverage'=>$m['coverage'],'version'=>$m['version']];
    if($input['action']==='catalog'){if(array_diff(array_keys($input),['schema','action']))throw new InvalidArgumentException('unexpected_fields');return [...$base,'chains'=>$m['chains']];}
    if($input['action']==='detail'){
        if(array_diff(array_keys($input),['schema','action','id']))throw new InvalidArgumentException('unexpected_fields');
        $id=$input['id']??'';if(!is_string($id)||!preg_match('/\A[A-Za-z0-9_-]{12}\z/',$id))throw new InvalidArgumentException('invalid_branch');
        $name=$m['details'][substr($id,0,2)]??null;$detail=$name?(shop_tile_read($directory,$name)[$id]??null):null;
        if(!$detail)throw new InvalidArgumentException('branch_unavailable');return [...$base,'detail'=>$detail];
    }
    // Reuse the strict existing bounds and field validation before enumerating cells.
    chain_browse_query(['version'=>$m['version'],'points'=>[]],$input);
    [$w,$s,$e,$n]=$input['bounds'];$alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';$rows=[];$kinds=[];
    for($x=max(0,(int)floor(($w+180)/360*4096));$x<=min(4095,(int)floor(($e+180)/360*4096));$x++){
      for($y=max(0,(int)floor(($s+90)/180*4096));$y<=min(4095,(int)floor(($n+90)/180*4096));$y++){
        $key=$alphabet[intdiv($x,64)].$alphabet[intdiv($y,64)].$alphabet[$x%64].$alphabet[$y%64];
        if(!isset($m['tiles'][$key]))continue;
        foreach(shop_tile_read($directory,$m['tiles'][$key]) as $row){
          if(($input['chainId']??'')!==''&&$row[1]!==$input['chainId'])continue;
          if($row[2]<$w*1e6||$row[2]>$e*1e6||$row[3]<$s*1e6||$row[3]>$n*1e6)continue;
          if(count($rows)===2000)return [...$base,'points'=>$rows,'kinds'=>$kinds,'truncated'=>true];
          // Category is the seventh field on disk only. The wire format stays six fields.
          if(isset($row[6]))$kinds[$row[0]]=$row[6];$rows[]=array_slice($row,0,6);
        }
      }
    }
    return [...$base,'points'=>$rows,'kinds'=>$kinds,'truncated'=>false];
}
// Worldwide discovery uses bounded Overpass queries and a shared, non-personal cache.
function world_shop_allowed_ids(string $ref,?callable $identity):array {
    $entry=$identity?$identity($ref):null;
    return array_values(array_unique(array_filter([substr(hash('sha256','osm:'.$ref),0,12),$entry['id']??null,...($entry['aliases']??[])])));
}
function world_shop_query(array $in,?callable $identity=null):string {
    if(($in['schema']??null)!==1||($in['world']??null)!==true)throw new InvalidArgumentException('invalid_request');
    if(($in['action']??'')==='detail'){
        if(array_diff(array_keys($in),['schema','action','world','id','sourceRef']))throw new InvalidArgumentException('unexpected_fields');
        $ref=$in['sourceRef']??'';
        if(!is_string($ref)||!preg_match('/\A(node|way|relation)\/([1-9][0-9]{0,15})\z/',$ref,$m)||!in_array($in['id']??'',world_shop_allowed_ids($ref,$identity),true))throw new InvalidArgumentException('invalid_branch');
        return '[out:json][timeout:8];'.$m[1].'('.$m[2].');out body center 1;';
    }
    if(($in['action']??'')!=='map'||array_diff(array_keys($in),['schema','action','world','bounds','chainId']))throw new InvalidArgumentException('invalid_request');
    $b=$in['bounds']??null;$chain=$in['chainId']??'';
    if(!is_array($b)||!array_is_list($b)||count($b)!==4||!is_string($chain)||($chain!==''&&!preg_match('/\AQ[1-9][0-9]*\z/',$chain)))throw new InvalidArgumentException('invalid_bounds');
    foreach($b as $v)if((!is_int($v)&&!is_float($v))||!is_finite((float)$v))throw new InvalidArgumentException('invalid_bounds');
    [$w,$s,$e,$n]=$b;if($w < -180||$e>180||$s < -90||$n>90||$e<=$w||$n<=$s||$e-$w>1||$n-$s>1)throw new InvalidArgumentException('invalid_bounds');
    $box=implode(',',array_map(fn($v)=>sprintf('%.6F',$v),[$s,$w,$n,$e]));$brand=$chain===''?'':'["brand:wikidata"="'.$chain.'"]';
    return '[out:json][timeout:8][maxsize:67108864];(nwr["shop"]["shop"!~"^(no|vacant)$"]'.$brand.'('.$box.');nwr["amenity"~"^(restaurant|cafe|fast_food|bar|pub|pharmacy|fuel|charging_station|bank|post_office)$"]'.$brand.'('.$box.'););out body center 2001;';
}
function shop_text(string $value,int $limit):string {
    return preg_match('/\A.{0,'.$limit.'}/us',$value,$match)?$match[0]:'';
}
function world_shop_result(array $data,array $in,?callable $identity=null):array {
    if(isset($data['remark'])){
        $remark=strtolower((string)$data['remark']);
        throw new RuntimeException(str_contains($remark,'memory')?'source_memory':((str_contains($remark,'timed out')||str_contains($remark,'timeout'))?'timeout':'source_query'));
    }
    if(!isset($data['elements'])||!is_array($data['elements']))throw new RuntimeException('Invalid source');
    $points=[];$kinds=[];$details=[];
    foreach(array_slice($data['elements'],0,2001) as $el){
        $t=$el['tags']??[];if(!is_array($t))continue;$kind=$t['shop']??$t['amenity']??'';
        if(!is_array($t)||(!isset($t['shop'])&&!in_array($kind,['restaurant','cafe','fast_food','bar','pub','pharmacy','fuel','charging_station','bank','post_office'],true))||in_array($kind,['no','vacant'],true))continue;
        if(!in_array($el['type']??'', ['node','way','relation'],true)||!is_int($el['id']??null)||$el['id']<1)continue;
        $lat=$el['lat']??$el['center']['lat']??null;$lng=$el['lon']??$el['center']['lon']??null;
        if(!is_numeric($lat)||!is_numeric($lng)||abs((float)$lat)>90||abs((float)$lng)>180)continue;
        $ref=$el['type'].'/'.$el['id'];$id=substr(hash('sha256','osm:'.$ref),0,12);
        $assigned=$identity?$identity($ref):null;if($assigned)$id=$assigned['id'];
        $brand=(string)($t['brand:wikidata']??'');$chain=preg_match('/\AQ[1-9][0-9]*\z/',$brand)?$brand:'';
        if($assigned&&isset($assigned['chainId']))$chain=$assigned['chainId'];
        if(($in['action']??'')==='detail'&&in_array($in['id'],world_shop_allowed_ids($ref,$identity),true))$id=$in['id'];
        if(($in['chainId']??'')!==''&&$chain!==$in['chainId'])continue;
        $name=shop_text((string)($t['name']??$t['brand']??$kind),300);
        $points[$ref]=[$id,$chain,(int)round((float)$lng*1e6),(int)round((float)$lat*1e6),$name,$ref];$kinds[$id]=shop_text((string)$kind,100);
        $website=(string)($t['website']??$t['contact:website']??'');
        $details[$id]=['id'=>$id,'chainId'=>$chain,'sourceRef'=>$ref,'name'=>$name,'kind'=>$kinds[$id],
          'address'=>shop_text(trim(implode(' ',array_filter([$t['addr:street']??'',$t['addr:housenumber']??'',$t['addr:postcode']??'',$t['addr:city']??'']))),500),
          'organizationId'=>$assigned['organizationId']??null,'countryCode'=>strtoupper((string)($t['addr:country']??'')),'status'=>'active','sources'=>[['source'=>'openstreetmap','id'=>$ref,'license'=>'ODbL-1.0']],'openingHours'=>shop_text((string)($t['opening_hours']??''),300),'website'=>str_starts_with($website,'https://')?substr($website,0,2000):''];
    }
    $base=['schema'=>1,'coverage'=>'WORLD','version'=>'v1-'.substr(hash('sha256',json_encode([$points,$details])),0,24)];
    if($in['action']==='detail'){
        $detail=$details[$in['id']]??null;if(!$detail||$detail['sourceRef']!==$in['sourceRef'])throw new RuntimeException('Place unavailable');
        return [...$base,'detail'=>$detail];
    }
    return [...$base,'points'=>array_slice(array_values($points),0,2000),'kinds'=>$kinds,'truncated'=>count($data['elements'])>2000];
}
final class WorldShopSourceFailure extends RuntimeException {
    public function __construct(public readonly array $diagnostics){parent::__construct('Source unavailable');}
}
// POST keeps Overpass QL out of URLs. GET is only used for an explicit
// method/content-type rejection; do not retry a rate-limited provider.
function world_shop_download(string $query,string $endpoint,string $method='POST',?float $deadline=null):string {
    $seconds=$deadline===null?28:(int)floor($deadline-microtime(true));
    if($seconds<1)throw new RuntimeException('timeout');
    $body=http_build_query(['data'=>$query]);
    $url=$method==='GET'?$endpoint.'?'.$body:$endpoint;
    $headers=['Accept: application/json','User-Agent: Sharon/1.0 (+https://sharon.life)'];
    if($method==='POST')$headers[]='Content-Type: application/x-www-form-urlencoded';
    if(function_exists('curl_init')){
        $handle=curl_init($url);$raw='';
        try{
            curl_setopt_array($handle,[CURLOPT_FOLLOWLOCATION=>false,CURLOPT_CONNECTTIMEOUT=>min(8,$seconds),CURLOPT_TIMEOUT=>$seconds,CURLOPT_HTTPHEADER=>$headers,CURLOPT_ENCODING=>'',
                CURLOPT_WRITEFUNCTION=>static function($handle,$chunk)use(&$raw){if(strlen($raw)+strlen($chunk)>5000000)return 0;$raw.=$chunk;return strlen($chunk);}]);
            if($method==='POST')curl_setopt_array($handle,[CURLOPT_POST=>true,CURLOPT_POSTFIELDS=>$body]);
            if(curl_exec($handle)===false)throw new RuntimeException(match(curl_errno($handle)){CURLE_OPERATION_TIMEDOUT=>'timeout',CURLE_SSL_CONNECT_ERROR,CURLE_PEER_FAILED_VERIFICATION=>'tls',default=>'connection'});
            $status=(int)curl_getinfo($handle,CURLINFO_RESPONSE_CODE);
            if($method==='POST'&&in_array($status,[405,415],true))return world_shop_download($query,$endpoint,'GET',$deadline);
            if($status!==200)throw new RuntimeException('http_'.$status);
            return $raw;
        }finally{curl_close($handle);}
    }
    $raw=@file_get_contents($url,false,stream_context_create(['http'=>['method'=>$method,'content'=>$method==='POST'?$body:'','timeout'=>$seconds,'follow_location'=>0,'ignore_errors'=>true,'header'=>implode("\r\n",$headers)."\r\n"]]),0,5000001);
    $status=0;if(preg_match('/HTTP\/\S+ ([0-9]{3})/',$http_response_header[0]??'',$match))$status=(int)$match[1];
    if($method==='POST'&&in_array($status,[405,415],true))return world_shop_download($query,$endpoint,'GET',$deadline);
    if($status!==0&&$status!==200)throw new RuntimeException('http_'.$status);
    if(!is_string($raw)){
        $warning=strtolower(error_get_last()['message']??'');
        throw new RuntimeException($status>=400?'http_'.$status:(str_contains($warning,'timed out')?'timeout':((str_contains($warning,'ssl')||str_contains($warning,'certificate'))?'tls':'connection')));
    }
    if(strlen($raw)>5000000)throw new RuntimeException('response_too_large');
    return $raw;
}
// Durable identity ledger is separate from the disposable response cache.
// Source hashes address lookup files only; random Sharon IDs are never recomputed from a source.
final class ShopIdentityLedger {
    private array $buckets=[];
    private array $dirty=[];
    public function __construct(private readonly string $directory){}
    public function get(string $ref,bool $allocate=false):?array {
        $prefix=substr(hash('sha256',$ref),0,2);$path=$this->directory.'/'.$prefix.'.json';
        if(is_link($this->directory)||is_link($path))throw new RuntimeException('Invalid identity storage');
        if(!isset($this->buckets[$prefix])){
            if(is_file($path)&&filesize($path)>16000000)throw new RuntimeException('Identity shard full');
            $this->buckets[$prefix]=is_file($path)?json_decode(file_get_contents($path),true,8,JSON_THROW_ON_ERROR):[];
        }
        $entry=$this->buckets[$prefix][$ref]??null;
        if($entry){if(!preg_match('/\A[A-Za-z0-9_-]{12}\z/',$entry['id']??''))throw new RuntimeException('Invalid identity');return $entry;}
        if(!$allocate)return null;
        $entry=['id'=>strtr(base64_encode(random_bytes(9)),'+/','-_'),'organizationId'=>strtr(base64_encode(random_bytes(9)),'+/','-_'),'aliases'=>[substr(hash('sha256','osm:'.$ref),0,12)]];
        $this->buckets[$prefix][$ref]=$entry;$this->dirty[$prefix]=true;return $entry;
    }
    // Caller holds world-cache/requests.lock. Commit before exposing any new IDs.
    public function commit():void {
        if(!$this->dirty)return;
        if(!is_dir($this->directory)&&!mkdir($this->directory,0700,true)&&!is_dir($this->directory))throw new RuntimeException('Identity storage unavailable');
        foreach($this->dirty as $prefix=>$_){
            $raw=json_encode($this->buckets[$prefix],JSON_THROW_ON_ERROR);if(strlen($raw)>16000000)throw new RuntimeException('Identity shard full');
            $path=$this->directory.'/'.$prefix.'.json';$temp=$path.'.'.bin2hex(random_bytes(4)).'.tmp';
            if(file_put_contents($temp,$raw,LOCK_EX)===false)throw new RuntimeException('Identity storage unavailable');
            @chmod($temp,0600);if(!rename($temp,$path)){@unlink($temp);throw new RuntimeException('Identity storage unavailable');}
        }
        $this->dirty=[];
    }
}
// Capability marker for tiles.php. Shared refresh uses the same cache, budget,
// request lock and ID ledger as the public map and detail routes.
const SHARON_SHARED_SHOP_REFRESH = true;
function world_shop_fetch(array $in,string $directory,?callable $download=null,bool $sharedRefresh=false):array {
    $tileDirectory=dirname($directory).'/shop-tiles';$manifest=shop_manifest($tileDirectory);$identityCache=[];
    $allocate=false;$ledger=new ShopIdentityLedger(dirname($directory).'/world-identities');
    $identity=function($ref)use($tileDirectory,$manifest,&$identityCache,$ledger,&$allocate){$name=$manifest['identities'][substr(hash('sha256',$ref),0,2)]??null;if(!$name)return $ledger->get($ref,$allocate);$identityCache[$name]??=shop_tile_read($tileDirectory,$name);$installed=$identityCache[$name][$ref]??null;if(!$installed)return $ledger->get($ref,$allocate);$prior=$ledger->get($ref);if($prior)$installed['aliases']=array_values(array_unique([...($installed['aliases']??[]),$prior['id'],...($prior['aliases']??[])]));return $installed;};
    $query=world_shop_query($in,$identity);
    if(!is_dir($directory)&&!mkdir($directory,0700,true)&&!is_dir($directory))throw new RuntimeException('Cache unavailable');
    if(is_link($directory))throw new RuntimeException('Invalid cache');
    $path=$directory.'/'.hash('sha256',$query.'identity-v2'.($manifest['version']??'')).'.json';
    $read=static function()use($path){if(is_link($path))throw new RuntimeException('Invalid cache');return is_file($path)&&filemtime($path)>time()-900?json_decode((string)file_get_contents($path),true,32,JSON_THROW_ON_ERROR):null;};
    if(($cached=$read())!==null)return $cached;
    $lock=fopen($directory.'/requests.lock','c+');if(!$lock||!flock($lock,LOCK_EX|LOCK_NB))throw new RuntimeException('Source busy');
    try{
        if(($cached=$read())!==null)return $cached;
        $budgetPath=$directory.'/budget.json';$budget=is_file($budgetPath)?json_decode((string)file_get_contents($budgetPath),true):[];
        if(($budget['day']??'')!==gmdate('Y-m-d'))$budget=['day'=>gmdate('Y-m-d'),'count'=>0,'last'=>0];
        if(($budget['count']??0)>=2000||(($in['action']??'')==='map'&&microtime(true)-($budget['last']??0)<1))throw new RuntimeException('Source busy');
        $budget['count']++;$budget['last']=microtime(true);file_put_contents($budgetPath,json_encode($budget),LOCK_EX);
        $data=null;$diagnostics=[];
        // Prefer the last successful worldwide provider, avoiding a slow failed
        // provider on every map move. No user-supplied URL is ever requested.
        $endpoints=['https://overpass.private.coffee/api/interpreter','https://overpass-api.de/api/interpreter'];
        $sourcePath=$directory.'/source.state';
        if(is_link($sourcePath))throw new RuntimeException('Invalid cache');
        $preferred=is_file($sourcePath)?trim((string)file_get_contents($sourcePath)):'';
        if(in_array($preferred,$endpoints,true))$endpoints=[$preferred,...array_values(array_diff($endpoints,[$preferred]))];
        // Only the server chooses providers. Keep two attempts and reserve
        // time for a worldwide fallback inside the client's 28 second limit.
        $regional='https://ovp.dresel.systems/api/interpreter';
        $deadline=null;
        if($sharedRefresh && $in['action']==='map'){
            [$west,$south,$east,$north]=$in['bounds'];
            if($west>=-12 && $east<=32 && $south>=35 && $north<=60)$endpoints=[$regional,$endpoints[0]];
            $deadline=microtime(true)+25;
        }
        foreach($endpoints as $i=>$endpoint){
          try{
            $until=$deadline!==null && $i===0?$deadline-10:$deadline;
            $raw=$download?$download($query,$endpoint):world_shop_download($query,$endpoint,'POST',$until);
            if(!is_string($raw)||strlen($raw)>5000000)continue;
            $parsed=json_decode($raw,true,32,JSON_THROW_ON_ERROR);$allocate=true;$data=world_shop_result($parsed,$in,$identity);
            if($endpoint!==$regional)file_put_contents($sourcePath,$endpoint,LOCK_EX);
            break;
          }catch(Throwable $e){$reason=$e->getMessage();$diagnostics[]=['source'=>parse_url($endpoint,PHP_URL_HOST),'reason'=>preg_match('/\A(timeout|tls|connection|source_memory|source_query|response_too_large|http_[0-9]{3})\z/',$reason)?$reason:'invalid_response'];}
        }
        if($data===null)throw new WorldShopSourceFailure($diagnostics);
        $ledger->commit();
        $temp=$path.'.'.bin2hex(random_bytes(4)).'.tmp';if(file_put_contents($temp,json_encode($data),LOCK_EX)===false)throw new RuntimeException('Cache unavailable');@chmod($temp,0600);if(!rename($temp,$path)){@unlink($temp);throw new RuntimeException('Cache unavailable');}
        $files=glob($directory.'/*.json')?:[];if(count($files)>512){$files=array_values(array_filter($files,fn($f)=>$f!==$budgetPath&&$f!==$path));usort($files,fn($a,$b)=>filemtime($a)<=>filemtime($b));foreach(array_slice($files,0,count($files)-510) as $file)@unlink($file);}
        return $data;
    }finally{flock($lock,LOCK_UN);fclose($lock);}
}

if(defined('SHARON_CHAINS_LIBRARY_ONLY'))return;
function chain_out(int $status,array $data):never{http_response_code($status);header('Content-Type: application/json; charset=utf-8');header('Cache-Control: no-store');echo json_encode($data,JSON_UNESCAPED_SLASHES|JSON_UNESCAPED_UNICODE);exit;}
ini_set('display_errors','0');
$origin=$_SERVER['HTTP_ORIGIN']??'';
if($origin!==''&&!in_array($origin,['https://stefan-van-dijk.github.io','https://sharon.life','https://www.sharon.life'],true))chain_out(403,['error'=>'origin_forbidden']);
if($origin!==''){header('Access-Control-Allow-Origin: '.$origin);header('Vary: Origin');}
header('Access-Control-Allow-Methods: POST, OPTIONS');header('Access-Control-Allow-Headers: Content-Type');header('X-Content-Type-Options: nosniff');
if(($_SERVER['REQUEST_METHOD']??'')==='OPTIONS'){http_response_code(204);exit;}
if(($_SERVER['REQUEST_METHOD']??'')!=='POST')chain_out(405,['error'=>'post_required']);
if(strtolower(trim(explode(';',$_SERVER['CONTENT_TYPE']??'')[0]))!=='application/json')chain_out(415,['error'=>'json_required']);
$raw=file_get_contents('php://input',false,null,0,8193);
if(!is_string($raw)||strlen($raw)>8192)chain_out(413,['error'=>'request_too_large']);
try{$input=json_decode($raw,true,16,JSON_THROW_ON_ERROR);if(!is_array($input))throw new InvalidArgumentException('invalid_request');}
catch(Throwable $e){chain_out(400,['error'=>'invalid_request']);}
$path=dirname(__DIR__).'/private/chains/register-v1.json';
try{
    if(isset($input['action'])){
        if(($input['schema']??null)!==1||!in_array($input['action'],['catalog','map','detail'],true))throw new InvalidArgumentException('invalid_request');
        if(($input['world']??false)===true)chain_out(200,world_shop_fetch($input,dirname($path).'/world-cache'));
        $directory=dirname($path);$manifest=shop_manifest($directory.'/shop-tiles');
        if($manifest)chain_out(200,shop_tile_query($manifest,$input,$directory.'/shop-tiles'));
        $browse=chain_register($directory.'/browse-v1.json',null,null,'chain_validate_browse','browse-v1.json',16000000);
        if($input['action']==='detail'){
            if(array_diff(array_keys($input),['schema','action','id']))throw new InvalidArgumentException('unexpected_fields');
            chain_out(200,chain_browse_detail($browse,(string)($input['id']??''),$directory.'/browse-details'));
        }
        chain_out(200,chain_browse_query($browse,$input));
    }
    $register=chain_register($path);
    chain_out(200,chain_bundle($register,$input));
}catch(InvalidArgumentException $e){chain_out(400,['error'=>$e->getMessage()]);}
catch(Throwable $e){
    if(($input['world']??false)===true){$code=match($e->getMessage()){'Source busy'=>'world_source_busy','Cache unavailable','Invalid cache'=>'world_cache_unavailable',default=>'world_source_unavailable'};chain_out(503,['error'=>$code,...($e instanceof WorldShopSourceFailure?['diagnostics'=>$e->diagnostics]:[])]);}
    chain_out(503,['error'=>'register_unavailable']);
}
