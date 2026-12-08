(ns tapalakbot.result-store-test
  (:require [clojure.test :refer [deftest is use-fixtures]]
            [tapalakbot.result-store :as result-store]))

(use-fixtures :each
  (fn [f]
    (with-redefs [result-store/result-pools (atom {})
                  result-store/ad-cache (atom {})]
      (f))))

(defn- open-view [cards shown-count]
  (let [cursor (result-store/cache-result-pool! "owner" "query" cards {})]
    (result-store/bind-result-message! "owner" cursor 101 :rich cards)
    (result-store/complete-result-delivery! "owner" cursor)
    cursor))

(defn- confirm-view [cursor action]
  (let [view (result-store/prepare-result-view! "owner" cursor 101 action)]
    (is (some? view))
    (is (true? (result-store/finish-result-view! view true)))
    view))




 (deftest drill-down-cache-follows-latest-order
   (reset! result-store/ad-cache {})
   (result-store/cache-ads! "tg-drill" [{:id :first} {:id :second}])
   (result-store/cache-ads! "tg-drill" [{:id :second} {:id :first}])
   (is (= :second (:id (result-store/get-ad "tg-drill" 1))))
   (is (= 1 (:result-index (result-store/get-ad "tg-drill" 1)))))

(deftest search-and-drilldown-lifetimes-are-independent
  (reset! result-store/ad-cache {})
  (let [search-only-owner "search-only"
        owner "independent"
        task-id "task-1"
        search-result {:query "camry" :cards [{:id :source}]
                       :candidates [{:id :source}]}]
    (result-store/cache-search! search-only-owner task-id search-result)
    (is (nil? (result-store/get-ad search-only-owner 1)))
    (is (= "camry"
           (:query (result-store/cached-search search-only-owner task-id))))
    (result-store/cache-ads! owner [{:id :drilldown}])
    (result-store/cache-search! owner task-id search-result)
    (swap! result-store/ad-cache assoc-in [owner :created-at] 0)
    (is (nil? (result-store/get-ad owner 1)))
    (is (nil? (get-in @result-store/ad-cache [owner :created-at])))
    (is (nil? (get-in @result-store/ad-cache [owner :cards])))
    (is (= "camry"
           (:query (result-store/cached-search owner task-id))))
    (is (= search-result
           (get-in @result-store/ad-cache [owner :search-result])))))

(deftest cursor-is-bound-to-owner-and-delivered-message
  (let [cursor (open-view [{:id 1} {:id 2}] 2)]
    (is (nil? (result-store/prepare-result-view! "other" cursor 101 :sort-menu)))
    (is (nil? (result-store/prepare-result-view! "owner" cursor 202 :sort-menu)))
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 :next)))
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 :back)))
    (let [view (confirm-view cursor :sort-menu)]
      (is (= [1 2] (mapv :id (:cards view))))
      (is (nil? (result-store/prepare-result-view! "owner" cursor 101 :sort-menu))))))

(deftest stale-state-is-removed-on-access
  (reset! result-store/ad-cache
          {"stale-user" {:created-at 0
                         :cards {1 {:id 1 :title "Expired"}}}})
  (is (nil? (result-store/get-ad "stale-user" 1)))
  (is (empty? @result-store/ad-cache))

  (let [cursor (open-view [{:id 1} {:id 2}] 1)]
    (swap! result-store/result-pools assoc-in [cursor :created-at] 0)
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 :next)))))


(deftest rejected-sort-cannot-consume-an-owned-view
  (let [cursor (open-view [{:id 1 :price 10 :currency "KGS"}] 1)]
    (is (nil? (result-store/prepare-result-view! "other" cursor 101 {:sort :price-desc})))
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 {:sort :invalid})))
    (is (= [1] (mapv :id (:cards (confirm-view cursor {:sort :price-desc})))))))

(deftest expired-sort-never-restores-stale-source-results
  (let [cursor (open-view [{:id 1}] 1)]
    (swap! result-store/result-pools assoc-in [cursor :created-at] 0)
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 {:sort :price-asc})))))

(deftest confirmed-numbering-preserves-gaps
  (result-store/cache-ads! "owner" [{:id :first :result-index 1}
                                   {:id :third :result-index 3}])
  (is (= :first (:id (result-store/get-ad "owner" 1))))
  (is (nil? (result-store/get-ad "owner" 2)))
  (is (= :third (:id (result-store/get-ad "owner" 3)))))

(deftest partial-group-sorts-the-entire-source-pool
  (let [cards (mapv #(hash-map :id % :price % :currency "KGS") (range 1 9))
        cursor (result-store/cache-result-pool! "owner" "query" cards {})]
    (result-store/bind-result-message! "owner" cursor 101 :rich (subvec cards 0 3))
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 :sort-menu)))
    (result-store/complete-result-delivery! "owner" cursor)
    (let [view (result-store/prepare-result-view! "owner" cursor 101 {:sort :price-desc})]
      (is (:multi? view))
      (is (= (vec (range 8 0 -1)) (mapv :id (:pool view))))
      (is (= (vec (range 1 9)) (mapv :result-index (:pool view))))
      (is (true? (result-store/finish-result-view! view true))))))



(deftest concurrent-clicks-can-reserve-only-one-edit
  (let [cursor (open-view [{:id 1} {:id 2}] 2)
        start (promise)
        workers (vec (repeatedly 2 #(future @start
                                            (result-store/prepare-result-view!
                                             "owner" cursor 101 :sort-menu))))
        _ (deliver start true)
        results (mapv #(deref % 1000 ::timeout) workers)
        prepared (first (filter map? results))]
    (is (= 1 (count (filter map? results))))
    (is (true? (result-store/finish-result-view! prepared true)))))


