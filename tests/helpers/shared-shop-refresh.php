<?php
declare(strict_types=1);
function check(bool $ok,string $label):void {
    if(!$ok)throw new RuntimeException($label);
}
// Mirror the deployed layout. Use a private test ledger and never contact Overpass.
$root=sys_get_temp_dir().'/sharon-refresh-'.bin2hex(random_bytes(6));
$environment=$root.'/environment';
$cache=$root.'/log/private/chains/world-cache';
mkdir($environment.'/api',0700,true);
mkdir($root.'/log/api',0700,true);
try {
    copy(__DIR__.'/../../server/environment.php',$environment.'/api/tiles.php');
    define('SHARON_ENV_LIBRARY_ONLY',true);
    require $environment.'/api/tiles.php';
    $read=['action'=>'shops-read','force'=>false,'bounds'=>[2.34,48.85,2.36,48.87]];
    $refresh=[...$read,'action'=>'shops-refresh'];
    [$status,$payload]=environment_shop_response($read,$environment);
    check($status===404 && $payload['sharedRefresh']===false,'partial deployment');
    copy(__DIR__.'/../../server/chains.php',$root.'/log/api/chains.php');
    [$status,$payload]=environment_shop_response($read,$environment);
    check($status===404 && $payload===['error'=>'shop_area_unavailable','sharedRefresh'=>true],'cold area');

    $calls=[];
    $element=['type'=>'node','id'=>123,'lat'=>48.857,'lon'=>2.351,
        'tags'=>['name'=>'Boulangerie','shop'=>'bakery','opening_hours'=>'Mo-Fr 09:00-17:00']];
    $source=function($query,$endpoint)use(&$calls,&$element){
        $calls[]=parse_url($endpoint,PHP_URL_HOST);
        if(count($calls)===1)return '{"remark":"timeout","elements":[]}';
        return json_encode(['elements'=>[$element,$element]]);
    };
    foreach(['points'=>[[]],'userId'=>'secret','endpoint'=>'example.org','bounds'=>null,'force'=>[]] as $key=>$value){
        [$status]=environment_shop_response([...$refresh,$key=>$value],$environment,$source);
        check($status===400 && !$calls,'untrusted input');
    }
    [$status,$data]=environment_shop_response($refresh,$environment,$source);
    check($status===200 && !$data['stale'] && !$data['truncated'],'complete snapshot');
    check($calls===['ovp.dresel.systems','overpass.private.coffee'],'regional failure falls back worldwide');
    check(count($data['points'])===1 && count($data['points'][0])===6,'compact unique point');
    $id=$data['points'][0][0];
    check(strlen($id)===12 && $data['points'][0][5]==='node/123' && $data['kinds'][$id]==='bakery','identity');
    [$status,$saved]=environment_shop_response($read,$environment,$source);
    check($status===200 && $saved['sharedRefresh'] && $saved['points']===$data['points'],'warm area');
    [$status,$warm]=environment_shop_response($refresh,$environment,$source);
    check($status===200 && $warm['points']===$saved['points'] && count($calls)===2,'second device skips source');
    $detail=world_shop_fetch(['schema'=>1,'action'=>'detail','world'=>true,'id'=>$id,'sourceRef'=>'node/123'],$cache,$source);
    check($detail['detail']['id']===$id && $detail['detail']['openingHours']==='Mo-Fr 09:00-17:00','shared identity supports detail');
    check($calls[2]==='overpass.private.coffee','detail uses worldwide source');

    // Recheck the same shop in overlapping bounds after the source changed.
    $overlap=[...$refresh,'bounds'=>[2.34,48.85,2.37,48.87]];
    $budget=$cache.'/budget.json';
    $used=json_decode(file_get_contents($budget),true);
    file_put_contents($budget,json_encode([...$used,'count'=>2000]));
    [$status]=environment_shop_response($overlap,$environment,$source);
    check($status===503 && count($calls)===3,'existing shared source budget');
    file_put_contents($budget,json_encode([...$used,'last'=>0]));
    $element['tags']['name']='Le Pain';
    [$status,$updated]=environment_shop_response($overlap,$environment,$source);
    check($status===200 && count($calls)===4 && $calls[3]==='ovp.dresel.systems','regional success');
    [$status,$saved]=environment_shop_response($read,$environment,$source);
    check(count($saved['points'])===1 && $saved['points'][0][0]===$id && $saved['points'][0][4]==='Le Pain','update in place');

    $far=[...$refresh,'bounds'=>[139.6,35.6,139.61,35.61]];
    file_put_contents($budget,json_encode([...$used,'last'=>0]));
    [$status]=environment_shop_response($far,$environment,function($query,$endpoint)use(&$calls){
        $calls[]=parse_url($endpoint,PHP_URL_HOST);
        return '{"remark":"timeout","elements":[]}';
    });
    check($status===503 && array_slice($calls,4)===['overpass.private.coffee','overpass-api.de'],'worldwide source failure');
    [$status]=environment_shop_response([...$far,'action'=>'shops-read'],$environment);
    check($status===404,'failed source must not mark the area checked');
    echo 'Shared refresh checks passed';
}finally{
    $entries=new RecursiveDirectoryIterator($root,FilesystemIterator::SKIP_DOTS);
    foreach(new RecursiveIteratorIterator($entries,RecursiveIteratorIterator::CHILD_FIRST) as $entry){
        if($entry->isDir())rmdir($entry->getPathname());
        else unlink($entry->getPathname());
    }
    rmdir($root);
}
