while read m p; do
  u=$(echo "$p" | sed -E 's#:type#contact#; s#:id#00000000-0000-7000-8000-000000000999#g; s#:key#nokey#; s#:[a-zA-Z]+#x#g')
  [ "$m" = "ALL" ] && m=POST
  c=$(curl -s -o /tmp/b -w "%{http_code}" -X $m -H 'content-type: application/json' -d '{}' "http://127.0.0.1:4000$u")
  echo "$c $m $p $(head -c 90 /tmp/b | tr '\n' ' ')"
done < ${ROUTES:-routes.txt}
