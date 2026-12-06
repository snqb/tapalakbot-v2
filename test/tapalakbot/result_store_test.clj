(ns tapalakbot.result-store-test
  (:require [clojure.test :refer [deftest is use-fixtures]]
            [tapalakbot.render :as render]
            [tapalakbot.result-store :as result-store]))

(use-fixtures :each
  (fn [f]
    (with-redefs [result-store/result-pools (atom {})
                  result-store/ad-cache (atom {})]
      (f))))

(defn- open-view
  ([cards shown-count] (open-view cards shown-count {}))
  ([cards shown-count context]
   (let [cursor (result-store/cache-result-pool! "owner" "query" cards shown-count context)]
     (result-store/bind-result-message! "owner" cursor 101 :rich)
     cursor)))

(defn- confirm-view [cursor action]
  (let [view (result-store/prepare-result-view! "owner" cursor 101 action)]
    (is (some? view))
    (is (true? (result-store/finish-result-view! view true)))
    view))

(deftest cursor-pages-through-ranked-pool-without-duplicates
  (let [cards (mapv (fn [id] {:id id :title (str "Card " id)}) (range 23))
        cursor (open-view cards render/page-size)
        {:keys [pages final-cursor]}
        (loop [cursor cursor pages []]
          (if-let [page (result-store/prepare-result-view! "owner" cursor 101 :next)]
            (do
              (is (< (count pages) 23) "pagination terminates")
              (is (true? (result-store/finish-result-view! page true)))
              (is (nil? (result-store/prepare-result-view! "owner" cursor 101 :next)))
              (if (< (count pages) 23)
                (recur (:cursor-id page) (conj pages page))
                {:pages pages :final-cursor cursor}))
            {:pages pages :final-cursor cursor}))
        delivered (into (subvec cards 0 render/page-size) (mapcat :cards pages))]
    (is (= [5 5 5 3] (mapv #(count (:cards %)) pages)))
    (is (= (vec (range 23)) (mapv :id delivered)))
    (is (= (vec (range 6 24)) (mapv :result-index (mapcat :cards pages))))
    (is (every? :has-more (butlast pages)))
    (is (false? (:has-more (last pages))))
    (let [back (confirm-view final-cursor :back)]
      (is (= (vec (range 15 20)) (mapv :id (:cards back))))
      (is (= (vec (range 16 21)) (mapv :result-index (:cards back))))
      (is (:has-more back)))))

(deftest small-pools-retain-sortable-cursor
  (let [cursor (open-view [{:id :high :price 200 :currency "KGS"}
                           {:id :low :price 100 :currency "KGS"}] 2)
        sorted (confirm-view cursor {:sort :price-asc})]
    (is (= [:low :high] (mapv :id (:cards sorted))))
    (is (= 1 (:start sorted)))
    (is (false? (:has-more sorted)))
    (is (false? (:has-back sorted)))))

(deftest sorting-resets-numbering-and-back-history-without-extending-expiry
  (let [cards (mapv (fn [n] {:id n :price n :currency "KGS"}) (range 1 13))
        created (- (System/currentTimeMillis) 10000)
        cursor (open-view cards 5 {:cache-created-at created})
        next-page (confirm-view cursor :next)
        menu (confirm-view (:cursor-id next-page) :sort-menu)
        sorted (confirm-view (:cursor-id menu) {:sort :price-desc})]
    (is (= [12 11 10 9 8] (mapv :id (:cards sorted))))
    (is (= [1 2 3 4 5] (mapv :result-index (:cards sorted))))
    (is (false? (:has-back sorted)))
    (is (false? (get-in sorted [:context :sort-menu?])))
    (is (= created (get-in @result-store/result-pools [(:cursor-id sorted) :created-at])))
    (is (nil? (result-store/prepare-result-view! "owner" (:cursor-id next-page) 101 :back)))
    (let [page (confirm-view (:cursor-id sorted) :next)]
      (is (= [7 6 5 4 3] (mapv :id (:cards page))))
      (is (= [6 7 8 9 10] (mapv :result-index (:cards page)))))))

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
  (let [cursor (open-view [{:id 1} {:id 2}] 1)]
    (is (nil? (result-store/prepare-result-view! "other" cursor 101 :next)))
    (is (nil? (result-store/prepare-result-view! "owner" cursor 202 :next)))
    (let [page (confirm-view cursor :next)]
      (is (= [2] (mapv :id (:cards page))))
      (is (nil? (result-store/prepare-result-view! "owner" cursor 101 :next))))))

(deftest stale-state-is-removed-on-access
  (reset! result-store/ad-cache
          {"stale-user" {:created-at 0
                         :cards {1 {:id 1 :title "Expired"}}}})
  (is (nil? (result-store/get-ad "stale-user" 1)))
  (is (empty? @result-store/ad-cache))

  (let [cursor (open-view [{:id 1} {:id 2}] 1)]
    (swap! result-store/result-pools assoc-in [cursor :created-at] 0)
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 :next)))))

(deftest sorted-pages-keep-the-current-view-context
  (let [cards (mapv (fn [n] {:id n :price n :currency "KGS"}) (range 1 13))
        cursor (open-view cards 5 {:cards cards :sort-mode :price-asc})
        sorted (confirm-view cursor {:sort :price-desc})
        page (confirm-view (:cursor-id sorted) :next)]
    (is (= [12 11 10 9 8] (mapv :id (:cards sorted))))
    (is (= [7 6 5 4 3] (mapv :id (:cards page))))
    (is (= :price-desc (:sort-mode page) (get-in page [:context :sort-mode])))
    (is (= (vec (range 12 0 -1)) (mapv :id (get-in page [:context :cards]))))))

(deftest rejected-sort-cannot-consume-an-owned-view
  (let [cursor (open-view [{:id 1 :price 10 :currency "KGS"}] 1)]
    (is (nil? (result-store/prepare-result-view! "other" cursor 101 {:sort :price-desc})))
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 {:sort :invalid})))
    (is (= [1] (mapv :id (:cards (confirm-view cursor {:sort :price-desc})))))))

(deftest expired-sort-never-restores-stale-source-results
  (let [cursor (open-view [{:id 1}] 1)]
    (swap! result-store/result-pools assoc-in [cursor :created-at] 0)
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 {:sort :price-asc})))))

(deftest failed-edit-keeps-the-visible-range-and-allows-the-same-action-again
  (let [cursor (open-view (mapv #(hash-map :id %) (range 1 12)) 5)
        prepared (result-store/prepare-result-view! "owner" cursor 101 :next)]
    (is (= [6 7 8 9 10] (mapv :id (:cards prepared))))
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 :next)))
    (result-store/finish-result-view! prepared false)
    (let [retry (result-store/prepare-result-view! "owner" cursor 101 :next)]
      (is (= (:cards prepared) (:cards retry)))
      (is (not (result-store/finish-result-view! prepared true))
          "a released reservation cannot commit another edit's page")
      (is (true? (result-store/finish-result-view! retry true)))
      (is (not (result-store/finish-result-view! retry true)))
      (let [back (confirm-view (:cursor-id retry) :back)]
        (is (= [1 2 3 4 5] (mapv :id (:cards back))))))))

(deftest failed-sort-preserves-order-and-previous-page-history
  (let [cards (mapv #(hash-map :id % :price % :currency "KGS") (range 1 12))
        cursor (open-view cards 5)
        second-page (confirm-view cursor :next)
        prepared (result-store/prepare-result-view!
                  "owner" (:cursor-id second-page) 101 {:sort :price-desc})]
    (result-store/finish-result-view! prepared false)
    (let [back (confirm-view (:cursor-id second-page) :back)]
      (is (= [1 2 3 4 5] (mapv :id (:cards back)))))))

(deftest concurrent-clicks-can-reserve-only-one-edit
  (let [cursor (open-view (mapv #(hash-map :id %) (range 1 12)) 5)
        start (promise)
        attempts (repeatedly 2 #(future @start
                                      (result-store/prepare-result-view! "owner" cursor 101 :next)))
        workers (vec attempts)
        _ (deliver start true)
        results (mapv #(deref % 1000 ::timeout) workers)
        prepared (first (filter map? results))]
    (is (not-any? #{::timeout} results))
    (is (= 1 (count (filter map? results))))
    (is (true? (result-store/finish-result-view! prepared true)))
    (is (= [6 7 8 9 10] (mapv :id (:cards prepared))))
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 :next)))))

(deftest sorting-menu-keeps-exact-view-history-and-original-expiry
  (doseq [[hops expected] [[0 [1 2 3 4 5]] [1 [6 7 8 9 10]] [2 [11 12]]]]
    (let [cards (mapv #(hash-map :id % :price % :currency "KGS") (range 1 13))
          created (- (System/currentTimeMillis) 10000)
          first-cursor (open-view cards 5 {:cache-created-at created})
          cursor (reduce (fn [cursor _] (:cursor-id (confirm-view cursor :next)))
                         first-cursor (range hops))
          state (get @result-store/result-pools cursor)
          invariant-keys [:cards :source-pool :start :offset :history :created-at :sort-mode]
          opened (confirm-view cursor :sort-menu)
          closed (confirm-view (:cursor-id opened) :sort-close)]
      (doseq [[view open?] [[opened true] [closed false]]]
        (is (= expected (mapv :id (:cards view))))
        (is (= expected (mapv :result-index (:cards view))))
        (is (= open? (get-in view [:context :sort-menu?])))
        (is (= (select-keys state invariant-keys)
               (select-keys (:next-state view) invariant-keys))))
      (is (nil? (result-store/prepare-result-view! "owner" cursor 101 :sort-menu)))
      (is (nil? (result-store/prepare-result-view! "foreign" (:cursor-id closed) 101 :sort-menu)))
      (is (nil? (result-store/prepare-result-view! "owner" (:cursor-id closed) 102 :sort-menu)))
      (when (pos? hops)
        (is (= (if (= hops 1) [1 2 3 4 5] [6 7 8 9 10])
               (mapv :id (:cards (confirm-view (:cursor-id closed) :back)))))))))

(deftest failed-menu-close-does-not-change-the-page-or-consume-navigation
  (let [cursor (open-view (mapv #(hash-map :id %) (range 1 12)) 5)
        menu (confirm-view cursor :sort-menu)
        close (result-store/prepare-result-view! "owner" (:cursor-id menu) 101 :sort-close)]
    (is (= [1 2 3 4 5] (mapv :id (:cards close))))
    (result-store/finish-result-view! close false)
    (let [next-page (confirm-view (:cursor-id menu) :next)]
      (is (= [6 7 8 9 10] (mapv :id (:cards next-page))))
      (is (false? (get-in next-page [:context :sort-menu?])))
      (is (= [1 2 3 4 5]
             (mapv :id (:cards (confirm-view (:cursor-id next-page) :back))))))))
